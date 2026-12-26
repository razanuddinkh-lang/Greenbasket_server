// @ts-nocheck
import mongoose from "mongoose";

const chatbotConfigSchema = new mongoose.Schema({
  key: { type: String, default: "default", unique: true, index: true },
  welcomeMessage: { type: String, default: "Hi! I’m your GreenBasket shopping assistant. Ask me about grocery products, meals, substitutions or weekly shopping lists.", maxlength: 600 },
  systemInstructions: { type: String, default: "", maxlength: 6000 },
  customMessages: { type: String, default: "", maxlength: 8000 },
  quickPrompts: { type: [String], default: ["Build a weekly grocery list", "What can I cook with chicken?", "Suggest a substitute for spinach" ] }
}, { timestamps: true });

export default mongoose.models.ChatbotConfig || mongoose.model("ChatbotConfig", chatbotConfigSchema);
