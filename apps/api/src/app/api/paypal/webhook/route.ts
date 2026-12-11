import { getPrisma } from "../../../../modules/prisma";
import { getOrganizationPayPalConfig, getPayPalConfig, verifyWebhook, webhookSchema } from "../../../../paypal/client";
import { handlePayPalWebhook } from "../../../../paypal/webhook";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const param = new URL(request.url).searchParams.get("organizationId");
  const organizationId = param === null ? undefined : Number(param);
  if (
    organizationId !== undefined &&
    (!Number.isInteger(organizationId) || organizationId < 1 || organizationId > 2_147_483_647)
  ) {
    return new Response(null, { status: 400 });
  }

  const body = await request.text();
  let receivedEvent: unknown;
  try {
    receivedEvent = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  const event = webhookSchema.safeParse(receivedEvent);
  if (!event.success) return new Response(null, { status: 400 });
  try {
    const prisma = getPrisma();
    const config = organizationId ? await getOrganizationPayPalConfig(prisma, organizationId) : getPayPalConfig();
    if (!config) return new Response(null, { status: 404 });
    if (!(await verifyWebhook(config, request.headers, receivedEvent))) return new Response(null, { status: 401 });
    await handlePayPalWebhook(prisma, config, event.data, organizationId);
    return new Response(null, { status: 204 });
  } catch {
    console.error("PayPal webhook processing failed.", event.data.event_type, event.data.id);
    return new Response(null, { status: 503 });
  }
}
