// @ts-nocheck
import mongoose from "mongoose";

// GreenBasket uses one database name in development and production.
const DATABASE_NAME = "greenbasket";

export async function connectDB() {
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is missing. Add it to server/.env.");
  }

  mongoose.set("strictQuery", true);
  await mongoose.connect(process.env.MONGODB_URI, {
    dbName: DATABASE_NAME,
    serverSelectionTimeoutMS: 15000,
  });

  console.log(`MongoDB connected: ${mongoose.connection.name}`);
}
