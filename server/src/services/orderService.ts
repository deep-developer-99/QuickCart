import mongoose, { Types } from "mongoose";

import Order from "../models/Order";
import Cart from "../models/Cart";
import Address from "../models/Address";
import Product from "../models/Product";
import { normalizeCheckoutItems } from "./checkoutService";
import {
  acquireCashfreeCheckoutLock,
  assertCashfreePurchaseResolved,
  cashfreeCheckoutLockKey,
  CashfreePurchaseBlockedError,
  releaseCashfreeCheckoutLock,
} from "./cashfreePaymentReconciliationService";
import {
  notifyCustomerAboutOrderStatus,
  notifyVendorsAboutNewOrder,
} from "./notificationService";
import { createPaginationMeta, getPagination } from "../utils/pagination";

interface CreateOrderData {
  addressId: string;
  paymentMethod: "COD" | "RAZORPAY" | "PAYTM";
  paymentId?: string;
  razorpayOrderId?: string;
  paytmOrderId?: string;
  paymentAttemptId?: string;
  donationSelected?: boolean;
  cartItems?: unknown;
  expectedTotal?: number;
}

interface CreateBuyNowOrderData {
  productId: string;
  variantId?: string;
  quantity: number;
  addressId: string;
  paymentMethod: "COD" | "RAZORPAY" | "PAYTM";
  paymentId?: string;
  razorpayOrderId?: string;
  paytmOrderId?: string;
  paymentAttemptId?: string;
}

export const createOrder = async (userId: string, data: CreateOrderData) => {
  const {
    addressId,
    paymentMethod,
    paymentId,
    razorpayOrderId,
    paytmOrderId,
    paymentAttemptId,
    donationSelected = false,
    cartItems: requestedItems,
    expectedTotal,
  } = data;

  if (paymentAttemptId) {
    const existingOrder = await Order.findOne({ paymentAttemptId, user: userId });
    if (existingOrder) return existingOrder;
  }

  let cashfreeLock: { key: string; token: string } | undefined;
  let cashfreeLockIdentity: string | undefined;
  if (paymentMethod === "COD") {
    const cart = requestedItems === undefined
      ? await Cart.findOne({ user: userId }).select("items")
      : null;
    const requestedLines = requestedItems === undefined
      ? (cart?.items ?? []).map((item: any) => ({
          productId: item.product.toString(),
          variantId: item.variantId?.toString() ?? "",
          quantity: item.quantity,
        }))
      : normalizeCheckoutItems(requestedItems);
    if (requestedLines.length) {
      cashfreeLockIdentity = cashfreeCheckoutLockKey(userId, "cart", requestedLines);
      cashfreeLock = await acquireCashfreeCheckoutLock(cashfreeLockIdentity);
      if (!cashfreeLock) throw new CashfreePurchaseBlockedError();
      try {
        await assertCashfreePurchaseResolved(userId, "cart", requestedLines);
      } catch (error) {
        await releaseCashfreeCheckoutLock(cashfreeLock);
        cashfreeLock = undefined;
        throw error;
      }
    }
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    if (paymentAttemptId) {
      const existingOrder = await Order.findOne({ paymentAttemptId, user: userId }).session(
        session,
      );
      if (existingOrder) {
        await session.commitTransaction();
        return existingOrder;
      }
    }

    // 1. Get user's cart
    const cart = requestedItems === undefined
      ? await Cart.findOne({ user: userId }).session(session)
      : null;
    const items = requestedItems === undefined
      ? (cart?.items ?? []).map((item: any) => ({
          productId: item.product.toString(),
          variantId: item.variantId?.toString() ?? "",
          quantity: item.quantity,
        }))
      : normalizeCheckoutItems(requestedItems);
    if (items.length === 0) throw new Error("Cart is empty");
    if (
      cashfreeLockIdentity &&
      cashfreeCheckoutLockKey(userId, "cart", items) !== cashfreeLockIdentity
    ) {
      throw new Error("Cart changed while checking payment status. Retry checkout.");
    }

    // 2. Check address belongs to this user
    const address = await Address.findOne({
      _id: addressId,
      user: userId,
    }).session(session);

    if (!address) {
      throw new Error("Address not found");
    }

    let totalAmount = 0;

    const orderItems = [];

    // 3. Validate products and calculate total
    for (const cartItem of items) {
      const product = await Product.findOne({
        _id: cartItem.productId,
        isActive: true,
      }).session(session);

      if (!product) {
        throw new Error("One or more products are no longer available");
      }

      const variant = cartItem.variantId ? product.variants?.find((item: any) => item._id.toString() === cartItem.variantId && item.isActive) : undefined;
      if (!variant) throw new Error(`Select an available variant for ${product.name}`);
      if (variant.stock < cartItem.quantity) {
        throw new Error(`Insufficient stock for ${product.name}`);
      }

      const itemPrice = variant.price;
      const discountedPrice = variant.discountPrice != null && variant.discountPrice < variant.price ? variant.discountPrice : variant.price;

      totalAmount += discountedPrice * cartItem.quantity;

      orderItems.push({
        product: product._id,
        variantId: variant._id, variantQuantity: variant.quantity, variantUnit: variant.unit,
        vendor: product.vendor,
        name: product.name,
        image: product.image,
        price: itemPrice,
        discountPrice: variant.discountPrice,
        finalPrice: discountedPrice,
        discountedPrice,
        quantity: cartItem.quantity,
      });
    }

    // Shipping policy: ₹40 for subtotal <= ₹99; free shipping above ₹99.
    // Apply consistently to COD and online payment methods.
    const subtotal = totalAmount;
    const shippingAmount = subtotal <= 99 ? 40 : 0;
    const donationAmount = donationSelected ? 1 : 0;
    totalAmount = subtotal + shippingAmount + donationAmount;
    if (expectedTotal !== undefined && (!Number.isFinite(expectedTotal) || Math.abs(totalAmount - expectedTotal) > 0.009)) {
      throw new Error("Checkout total changed. Review the latest prices and try again.");
    }

    // 4. Reduce stock safely
    for (const cartItem of items) {
      const variantId = cartItem.variantId;
      if (!variantId) throw new Error("Cart item is missing a selected variant");
      const updatedProduct = await Product.findOneAndUpdate(
        { _id: cartItem.productId, isActive: true, variants: { $elemMatch: { _id: variantId, isActive: true, stock: { $gte: cartItem.quantity } } } },
        { $inc: { "variants.$.stock": -cartItem.quantity } },
        {
          new: true,
          session,
        },
      );

      if (!updatedProduct) {
        throw new Error(
          "Stock changed while placing the order. Please try again.",
        );
      }
    }

    // 5. Create order
    const [order] = await Order.create(
      [
        {
          user: new Types.ObjectId(userId),
          items: orderItems,
          address: new Types.ObjectId(addressId),
          paymentMethod,
          paymentId,
          razorpayOrderId,
          paytmOrderId,
          paymentAttemptId: paymentAttemptId
            ? new Types.ObjectId(paymentAttemptId)
            : undefined,
          shippingAmount,
          donationAmount,
          totalAmount,
          status: "Placed",
        },
      ],
      {
        session,
      },
    );

    // 6. Clear cart
    if (cart) {
      cart.items = [];
      await cart.save({ session });
    }

    // 7. Commit transaction
    await session.commitTransaction();

    try {
      await notifyVendorsAboutNewOrder(
        orderItems.map((item) => item.vendor.toString()),
        order._id.toString(),
        orderItems.reduce((total, item) => total + item.quantity, 0),
      );
    } catch (notificationError) {
      console.error("New order notification error:", notificationError);
    }

    return order;
  } catch (error: any) {
    await session.abortTransaction();
    if (paymentAttemptId && error?.code === 11000) {
      const existingOrder = await Order.findOne({ paymentAttemptId, user: userId });
      if (existingOrder) return existingOrder;
    }
    throw error;
  } finally {
    await session.endSession();
    if (cashfreeLock) {
      try {
        await releaseCashfreeCheckoutLock(cashfreeLock);
      } catch {
        console.error("A COD Cashfree checkout lock needs operational review.");
      }
    }
  }
};

// Create Order By Buy Now
export const createBuyNowOrder = async (
  userId: string,
  data: CreateBuyNowOrderData,
) => {
  const {
    productId,
    quantity,
    addressId,
    paymentMethod,
    paymentId,
    razorpayOrderId,
    paytmOrderId,
    paymentAttemptId,
  } = data;

  if (paymentAttemptId) {
    const existingOrder = await Order.findOne({ paymentAttemptId, user: userId });
    if (existingOrder) return existingOrder;
  }

  const purchaseLines = [{
    productId,
    variantId: data.variantId || "",
    quantity,
  }];
  const cashfreeLock = paymentMethod === "COD"
    ? await acquireCashfreeCheckoutLock(
        cashfreeCheckoutLockKey(userId, "buyNow", purchaseLines),
      )
    : undefined;
  if (paymentMethod === "COD" && !cashfreeLock) {
    throw new CashfreePurchaseBlockedError();
  }
  if (cashfreeLock) {
    try {
      await assertCashfreePurchaseResolved(userId, "buyNow", purchaseLines);
    } catch (error) {
      await releaseCashfreeCheckoutLock(cashfreeLock);
      throw error;
    }
  }

  if (!Number.isInteger(quantity) || quantity < 1) {
    if (cashfreeLock) await releaseCashfreeCheckoutLock(cashfreeLock);
    throw new Error("Quantity must be at least 1");
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    if (paymentAttemptId) {
      const existingOrder = await Order.findOne({ paymentAttemptId, user: userId }).session(
        session,
      );
      if (existingOrder) {
        await session.commitTransaction();
        return existingOrder;
      }
    }

    // 1. Check address belongs to this user
    const address = await Address.findOne({
      _id: addressId,
      user: userId,
    }).session(session);

    if (!address) {
      throw new Error("Address not found");
    }

    // 2. Get the selected product
    const product = await Product.findOne({
      _id: productId,
      isActive: true,
    }).session(session);

    if (!product) {
      throw new Error("Product not found or is no longer available");
    }

    // 3. Check stock
    const variantId = data.variantId;
    const variant = variantId ? product.variants?.find((item: any) => item._id.toString() === variantId && item.isActive) : undefined;
    if (!variant) throw new Error("Select an available product variant");
    if (variant.stock < quantity) {
      throw new Error(`Insufficient stock for ${product.name}`);
    }

    // 4. Calculate price
    const itemPrice = variant.price;
    const discountedPrice = variant.discountPrice != null && variant.discountPrice < variant.price ? variant.discountPrice : variant.price;

    const subtotal = discountedPrice * quantity;
    // Shipping policy: ₹40 for subtotal <= ₹99; free shipping above ₹99.
    const shippingAmount = subtotal <= 99 ? 40 : 0;
    const totalAmount = subtotal + shippingAmount;

    // 5. Reduce stock safely
    const updatedProduct = await Product.findOneAndUpdate(
      { _id: productId, isActive: true, variants: { $elemMatch: { _id: variant._id, isActive: true, stock: { $gte: quantity } } } },
      { $inc: { "variants.$.stock": -quantity } },
      {
        new: true,
        session,
      },
    );

    if (!updatedProduct) {
      throw new Error(
        "Stock changed while placing the order. Please try again.",
      );
    }

    // 6. Create order
    const orderItems = [
      {
        product: product._id,
        variantId: variant._id, variantQuantity: variant.quantity, variantUnit: variant.unit,
        vendor: product.vendor,
        name: product.name,
        image: product.image,
        price: itemPrice,
        discountPrice: variant.discountPrice,
        finalPrice: discountedPrice,
        discountedPrice,
        quantity,
      },
    ];

    const [order] = await Order.create(
      [
        {
          user: new Types.ObjectId(userId),
          items: orderItems,
          address: new Types.ObjectId(addressId),
          paymentMethod,
          paymentId,
          razorpayOrderId,
          paytmOrderId,
          paymentAttemptId: paymentAttemptId
            ? new Types.ObjectId(paymentAttemptId)
            : undefined,
          shippingAmount,
          totalAmount,
          status: "Placed",
        },
      ],
      {
        session,
      },
    );

    // IMPORTANT:
    // Buy Now does NOT modify or clear the user's cart.

    // 7. Commit transaction
    await session.commitTransaction();

    // 8. Notify vendor
    try {
      await notifyVendorsAboutNewOrder(
        [product.vendor.toString()],
        order._id.toString(),
        quantity,
      );
    } catch (notificationError) {
      console.error("Buy Now notification error:", notificationError);
    }

    return order;
  } catch (error: any) {
    await session.abortTransaction();
    if (paymentAttemptId && error?.code === 11000) {
      const existingOrder = await Order.findOne({ paymentAttemptId, user: userId });
      if (existingOrder) return existingOrder;
    }
    throw error;
  } finally {
    await session.endSession();
    if (cashfreeLock) {
      try {
        await releaseCashfreeCheckoutLock(cashfreeLock);
      } catch {
        console.error("A Buy Now Cashfree checkout lock needs operational review.");
      }
    }
  }
};

// Get My Orders
export const getMyOrders = async (
  userId: string,
  page?: unknown,
  limit?: unknown,
) => {
  const pagination = getPagination(page, limit);
  const filter = { user: userId };
  const [orders, totalItems] = await Promise.all([
    Order.find(filter)
      .populate({
        path: "address",
        select: "fullName phone addressLine city state pincode latitude longitude isDefault",
      })
      .populate({
        path: "items.product",
        select: "name image price",
      })
      .populate({
        path: "items.vendor",
        select: "shopName address city state pincode latitude longitude",
      })
      .sort({ createdAt: -1 })
      .skip(pagination.skip)
      .limit(pagination.limit),
    Order.countDocuments(filter),
  ]);

  if (!orders) {
    throw new Error("Order not found");
  }

  return {
    data: orders,
    pagination: createPaginationMeta(
      pagination.page,
      pagination.limit,
      totalItems,
    ),
  };
};

// Get Single Order
export const getOrderById = async (orderId: string, userId: string) => {
  const order = await Order.findOne({
    _id: orderId,
    user: userId,
  })
    .populate({
      path: "address",
      select: "fullName phone addressLine city state pincode latitude longitude isDefault",
    })
    .populate({
      path: "items.product",
      select: "name image price discountPrice",
    })
    .populate({
      path: "items.vendor",
      select: "shopName address city state pincode latitude longitude",
    });

  if (!order) {
    throw new Error("Order not found");
  }

  return order;
};

// Get Vendor Orders
export const getVendorOrders = async (
  vendorId: string,
  page?: unknown,
  limit?: unknown,
) => {
  const pagination = getPagination(page, limit);
  const filter = {
    "items.vendor": vendorId,
  };
  const [orders, totalItems] = await Promise.all([
    Order.find(filter)
      .populate("user", "name email phone")
      .populate({
        path: "address",
        select: "fullName phone addressLine city state pincode latitude longitude isDefault",
      })
      .populate({
        path: "items.product",
        select: "name image price",
      })
      .populate({
        path: "items.vendor",
        select: "shopName address city state pincode latitude longitude",
      })
      .sort({ createdAt: -1 })
      .skip(pagination.skip)
      .limit(pagination.limit),
    Order.countDocuments(filter),
  ]);

  return {
    data: orders,
    pagination: createPaginationMeta(
      pagination.page,
      pagination.limit,
      totalItems,
    ),
  };
};

// Changing Order Status By Vendor
type OrderStatus = "Placed" | "Accepted" | "Out for Delivery" | "Delivered";

export const updateVendorOrderStatus = async (
  orderId: string,
  vendorId: string,
  newStatus: OrderStatus,
) => {
  const order = await Order.findOne({
    _id: orderId,
    "items.vendor": vendorId,
  });

  if (!order) {
    throw new Error("Order not found or access denied");
  }

  const statusFlow: Record<OrderStatus, OrderStatus | null> = {
    Placed: "Accepted",
    Accepted: "Out for Delivery",
    "Out for Delivery": "Delivered",
    Delivered: null,
  };

  const currentStatus = order.status;

  if (currentStatus === newStatus) {
    throw new Error("Order is already in this status");
  }

  if (statusFlow[currentStatus] !== newStatus) {
    throw new Error(
      `Invalid status transition: ${currentStatus} → ${newStatus}`,
    );
  }

  const updatedOrder = await Order.findOneAndUpdate(
    { _id: order._id, "items.vendor": vendorId, status: currentStatus },
    { $set: { status: newStatus } },
    { new: true },
  );

  if (!updatedOrder) {
    throw new Error("Order status changed while this request was processing");
  }

  try {
    await notifyCustomerAboutOrderStatus(
      updatedOrder.user.toString(),
      updatedOrder._id.toString(),
      newStatus,
      vendorId,
    );
  } catch (notificationError) {
    console.error(
      "Customer order status notification error:",
      notificationError,
    );
  }

  return updatedOrder;
};

// Vendor Dashboard
export const getVendorDashboard = async (vendorId: string) => {
  const vendorObjectId = new Types.ObjectId(vendorId);

  const [productStats, orderStats] = await Promise.all([
    Product.countDocuments({
      vendor: vendorObjectId,
    }),

    Order.aggregate([
      {
        $unwind: "$items",
      },
      {
        $match: {
          "items.vendor": vendorObjectId,
        },
      },
      {
        $group: {
          _id: null,

          orderIds: {
            $addToSet: "$_id",
          },

          totalItemsSold: {
            $sum: "$items.quantity",
          },

          totalSales: {
            $sum: {
              $multiply: ["$items.price", "$items.quantity"],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,

          totalOrders: {
            $size: "$orderIds",
          },

          totalItemsSold: 1,
          totalSales: 1,
        },
      },
    ]),
  ]);

  return {
    totalProducts: productStats,
    totalOrders: orderStats[0]?.totalOrders ?? 0,
    totalItemsSold: orderStats[0]?.totalItemsSold ?? 0,
    totalSales: orderStats[0]?.totalSales ?? 0,
  };
};

export type VendorSalesPeriod = "7d" | "30d" | "90d";

interface VendorSalesPoint {
  date: string;
  sales: number;
  itemsSold: number;
  orders: number;
}

export const getVendorSalesOverview = async (
  vendorId: string,
  period: VendorSalesPeriod = "30d",
): Promise<VendorSalesPoint[]> => {
  const vendorObjectId = new Types.ObjectId(vendorId);
  const days = period === "90d" ? 90 : period === "7d" ? 7 : 30;

  const startDate = new Date();
  startDate.setHours(0, 0, 0, 0);
  startDate.setDate(startDate.getDate() - (days - 1));

  const overview = await Order.aggregate<VendorSalesPoint>([
    {
      $match: {
        createdAt: { $gte: startDate },
        "items.vendor": vendorObjectId,
      },
    },
    {
      $unwind: "$items",
    },
    {
      $match: {
        "items.vendor": vendorObjectId,
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: "%Y-%m-%d",
            date: "$createdAt",
            timezone: "Asia/Kolkata",
          },
        },
        sales: {
          $sum: {
            $multiply: ["$items.price", "$items.quantity"],
          },
        },
        itemsSold: {
          $sum: "$items.quantity",
        },
        orderIds: {
          $addToSet: "$_id",
        },
      },
    },
    {
      $project: {
        _id: 0,
        date: "$_id",
        sales: 1,
        itemsSold: 1,
        orders: { $size: "$orderIds" },
      },
    },
    {
      $sort: {
        date: 1,
      },
    },
  ]);

  // Normalize the accidental spacing in the aggregation field if necessary.
  const overviewByDate = new Map(overview.map((item) => [item.date, item]));

  const result: VendorSalesPoint[] = [];

  for (let index = 0; index < days; index += 1) {
    const date = new Date(startDate);
    date.setDate(startDate.getDate() + index);

    const dateKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);

    const point = overviewByDate.get(dateKey);

    result.push({
      date: dateKey,
      sales: Number(point?.sales ?? 0),
      itemsSold: Number(point?.itemsSold ?? 0),
      orders: Number(point?.orders ?? 0),
    });
  }

  return result;
};
