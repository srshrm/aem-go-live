/*
 * Mock of the Salesforce Marketing Cloud Personalization (MCP) server-side
 * Event API, for demos only. Answers POST /api2/event/<dataset> with
 * { campaignResponses: [...] } like an MCP Server-Side Campaign Template whose
 * payload is { contentZone, variant }.
 *
 * Demo campaigns (content zone `promo`, variant `festive`):
 *   - "Festive Season Promo": utm_campaign festive|diwali, or country IN.
 *   - Holdout: utm_content=sf-control puts the visitor in the Control group.
 * Fault knobs (utm_content): sf-fail -> HTTP 500, sf-slow -> 1.5 s delay
 * (the edge gives the engine 300 ms, then the Rule rows decide).
 * Anything else: no campaign qualifies for the zone (no response for it).
 */

const CAMPAIGNS = [
  {
    campaignId: 'cmp-1001',
    campaignName: 'Festive Season Promo',
    experienceId: 'exp-2001',
    experienceName: 'Festive hero video',
    contentZone: 'promo',
    variant: 'festive',
    qualifies: ({ params, country }) => ['festive', 'diwali'].includes(params.get('utm_campaign'))
      || country === 'IN',
  },
];

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return json({ ok: true, engine: 'salesforce-mcp-mock' });
    if (!/^\/api2\/(auth)?event\/[\w-]+$/.test(url.pathname)) return json({ error: 'not found' }, 404);
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    if (env.MCP_API_TOKEN && request.headers.get('authorization') !== `Basic ${btoa(env.MCP_API_TOKEN)}`) {
      return json({ error: 'unauthorized' }, 401);
    }

    let event;
    try { event = await request.json(); } catch { return json({ error: 'bad JSON' }, 400); }
    const zones = event?.source?.contentZones || [];
    const params = new URL(event?.source?.url || '/', 'https://site.invalid').searchParams;
    const country = event?.user?.attributes?.country;
    const knob = params.get('utm_content');

    if (knob === 'sf-fail') return json({ error: 'simulated MCP outage' }, 500);
    if (knob === 'sf-slow') await new Promise((r) => { setTimeout(r, 1500); });

    const campaignResponses = CAMPAIGNS
      .filter((c) => zones.includes(c.contentZone) && c.qualifies({ params, country }))
      .map((c) => ({
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        experienceId: c.experienceId,
        experienceName: c.experienceName,
        userGroup: knob === 'sf-control' ? 'Control' : 'Default',
        type: 'ServerSideCampaign',
        payload: { contentZone: c.contentZone, variant: c.variant },
      }));
    console.log(JSON.stringify({ zones, country, utm_campaign: params.get('utm_campaign'), knob, matched: campaignResponses.map((c) => c.campaignId) }));
    return json({ campaignResponses });
  },
};
