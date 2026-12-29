import nodemailer from "nodemailer";

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim(),
  );
}

export async function sendGreenBasketEmail(message: OutgoingEmail): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const configuredPort = Number(process.env.SMTP_PORT || 587);
  const port = Number.isFinite(configuredPort) && configuredPort > 0 ? configuredPort : 587;

  if (!host || !user || !pass) {
    throw new Error(
      "Email delivery is not configured. Set SMTP_HOST, SMTP_USER and SMTP_PASS in the Express server environment.",
    );
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE.toLowerCase() === "true"
      : port === 465,
    auth: { user, pass },
    // Fail fast instead of leaving the forgot-password request hanging when SMTP is unreachable.
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  await transporter.sendMail({
    from: process.env.SMTP_FROM?.trim() || `GreenBasket <${user}>`,
    ...message,
  });
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[character] || character;
  });
}
