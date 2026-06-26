export async function GET() {
  return new Response(
    "! PhoneFilter category chunk subscriptions are disabled. Device categories now sync through the configured DNS provider.\n",
    {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    },
  );
}
