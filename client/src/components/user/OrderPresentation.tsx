import { FiCheck, FiClock, FiPackage, FiTruck } from "react-icons/fi";
import ProductImage from "./ProductImage";
import type { OrderStatus } from "../../types/order";
import "./OrderCard.css";

const statusIcons = {
  Placed: FiClock,
  Accepted: FiPackage,
  "Out for Delivery": FiTruck,
  Delivered: FiCheck,
};

export const OrderStatusIcon = ({ status }: { status: OrderStatus }) => {
  const Icon = statusIcons[status] || FiPackage;
  return <span className="order-status-icon" data-status={status} aria-hidden="true"><Icon /></span>;
};

export const OrderThumbnail = ({ src, name }: { src?: string | null; name?: string }) => {
  const displayName = name || "??";
  return <span className="order-thumbnail" aria-hidden="true">
    <ProductImage name={displayName} image={src} className="order-thumbnail-image" />
  </span>;
};
