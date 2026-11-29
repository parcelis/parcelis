import assert from "node:assert/strict";
import test from "node:test";
import { isPublicWebhookAddress, parseWebhookDestination } from "@parcelis/db";
import { classifyWebhookResponse, resolveWebhookAddress, signWebhookBody } from "../processors/webhook.processor.js";

test("only accepts public HTTPS destinations and excludes private and special-purpose addresses", () => {
  for (const url of [
    "http://receiver.parcelis.dev",
    "https://someone:password@receiver.parcelis.dev",
    "https://receiver.parcelis.dev/path#fragment",
    "https://localhost./hook",
    "https://host.docker.internal/hook",
    "https://2130706433/",
    "https://169.254.169.254/",
    "https://[::ffff:127.0.0.1]/",
    "https://[64:ff9b::a00:1]/",
  ]) {
    assert.throws(() => parseWebhookDestination(url), /^Error: A public HTTPS webhook destination is required\.$/);
  }

  for (const address of ["100.64.0.1", "192.168.1.3", "224.1.2.3", "0.1.2.3", "2001:db8::1", "2002::1", "fc00::1"]) {
    assert.equal(isPublicWebhookAddress(address), false, address);
  }

  assert.equal(isPublicWebhookAddress("8.8.8.8"), true);
  assert.equal(isPublicWebhookAddress("2606:4700::1111"), true);
  assert.equal(parseWebhookDestination("https://receiver.parcelis.dev/hook?token=one").pathname, "/hook");
});

test("DNS pinning rejects mixed address sets and times out incomplete resolution", async () => {
  const signal = new AbortController().signal;
  const publicAddress = { address: "8.8.8.8", family: 4 };
  const resolve = async (_hostname: string, options: { all: true }) => {
    assert.equal(options.all, true);
    return [publicAddress];
  };

  assert.deepEqual(await resolveWebhookAddress("receiver.parcelis.dev", signal, resolve), publicAddress);
  assert.equal(
    await resolveWebhookAddress("receiver.parcelis.dev", signal, async () => [
      publicAddress,
      { address: "127.0.0.1", family: 4 },
    ]),
    null,
  );

  const abort = new AbortController();
  const pending = resolveWebhookAddress("receiver.parcelis.dev", abort.signal, () => new Promise(() => {}));
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("signs the timestamp and complete JSON bytes", () => {
  assert.equal(
    signWebhookBody("receiver-secret", "1795881840", '{"title":"Hallway"}'),
    "v1=4a9c81303e3b4b2107ee64425db1633aed5669869498e1de3d75e62905d8a656",
  );
});

test("acknowledges 2xx and only retries throttling and 5xx statuses", () => {
  assert.deepEqual(classifyWebhookResponse(204), { outcome: "sent", httpStatus: 204 });
  for (const httpStatus of [301, 307, 400, 404]) {
    assert.deepEqual(classifyWebhookResponse(httpStatus), { outcome: "failed", error: "http_error", httpStatus });
  }
  for (const httpStatus of [429, 500, 503]) {
    assert.deepEqual(classifyWebhookResponse(httpStatus), { outcome: "retry", error: "http_error", httpStatus });
  }
});
