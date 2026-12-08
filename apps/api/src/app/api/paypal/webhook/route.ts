import { getPrisma } from "../../../../modules/prisma";
import { getPayPalConfig, verifyWebhook, webhookSchema } from "../../../../paypal/client";
import { handlePayPalWebhook } from "../../../../paypal/webhook";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const config = getPayPalConfig();
  if (!config) return new Response(null, { status: 404 });

  const event = webhookSchema.safeParse(await request.json().catch(() => null));
  if (!event.success) return new Response(null, { status: 400 });
  try {
    const prisma = getPrisma();
    if (!(await verifyWebhook(config, request.headers, event.data))) return new Response(null, { status: 401 });
    await handlePayPalWebhook(prisma, config, event.data);
    return new Response(null, { status: 204 });
  } catch {
    console.error("PayPal webhook processing failed.", event.data.event_type, event.data.id);
    return new Response(null, { status: 503 });
  }
}
