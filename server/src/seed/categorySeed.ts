import dotenv from "dotenv";
import connectDB from "../config/db";
import Category from "../models/Category";

dotenv.config();

const categories = [
  "Grocery",
  "Fruits & Vegetables",
  "Dairy",
  "Snacks",
  "Beverages",
  "Household",
];

const seedCategories = async (): Promise<void> => {
  try {
    await connectDB();

    const existingCategories = await Category.countDocuments({});
    if (existingCategories > 0) {
      throw new Error(`Refusing to seed categories into a non-empty database (${existingCategories} existing records). This legacy seed is restricted to an empty database.`);
    }

    await Category.insertMany(
      categories.map((name) => ({
        name,
        isActive: true,
      })),
    );

    console.log("Categories seeded successfully");

    process.exit(0);
  } catch (error) {
    console.error("Category seeding failed:", error);

    process.exit(1);
  }
};

seedCategories();
