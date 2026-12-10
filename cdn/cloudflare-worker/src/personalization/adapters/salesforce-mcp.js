/*
 * Adapter between the decision API (v1) and Salesforce Marketing Cloud
 * Personalization (MCP, formerly Interaction Studio) server-side Event API:
 *
 *   POST https://<account>.<instance>.evergage.com/api2/event/<dataset>
 *   Authorization: Basic base64(<API token id>:<API token secret>)
 *
 * Site-owned (install-edge never touches it). It runs at the edge and in the
 * /pzn/decide route only, never in the browser: the dataset and the token are
 * server configuration.
 *
 * Contract with the MCP marketer (one Server-Side Campaign Template):
 *   - each personalized section is a content zone named after its
 *     `Personalization` id (e.g. `promo`);
 *   - the template payload is { "contentZone": "<id>", "variant": "<name>" },
 *     where <name> is one of the section's Personalization Variants;
 *   - the Control user group answers as the control (authored default).
 *
 * Privacy: only page path, allowed URL params (utm_*), referrer host, geo,
 * new/returning and device are sent. No profile data. The anonymousId is a
 * fresh random id per request: wire a consented, site-approved identity
 * before production if MCP should build profiles.
 *
 * Modeled on the MCP Event API docs; confirm field names against the tenant
 * before switching from the mock.
 */

/**
 * @param {object} options
 * @param {string} [options.action] MCP action name for the page view
 * @param {string} [options.application] MCP source.application
 * @param {Function} [options.newId]
 * @returns {{mapRequest: Function, mapResponse: Function, headers: Function}}
 */
export default function createSalesforceMcpAdapter({
  action = 'Page View',
  application = 'aem-eds-edge',
  newId = () => crypto.randomUUID(),
} = {}) {
  function mapRequest(v1) {
    const { context = {}, page = {} } = v1;
    const query = new URLSearchParams(context.params || {}).toString();
    return {
      body: {
        action,
        user: {
          anonymousId: newId(),
          attributes: {
            ...(context.geo?.country ? { country: context.geo.country } : {}),
            ...(context.geo?.region ? { region: context.geo.region } : {}),
            ...(context.visitor ? { visitorType: context.visitor } : {}),
            ...(context.device ? { deviceType: context.device } : {}),
          },
        },
        source: {
          channel: 'Web',
          application,
          url: `${page.path || '/'}${query ? `?${query}` : ''}`,
          ...(context.referrer ? { urlReferrer: `https://${context.referrer}/` } : {}),
          ...(page.locale ? { locale: page.locale.replace('-', '_') } : {}),
          pageType: v1.mode === 'edge' ? 'edge' : 'web',
          contentZones: v1.placeholders.map((p) => p.id),
        },
        flags: { noCampaigns: false, pageView: true },
      },
    };
  }

  function mapResponse(json, v1) {
    const decisions = {};
    const responses = Array.isArray(json?.campaignResponses) ? json.campaignResponses : [];
    v1.placeholders.forEach((placeholder) => {
      const hit = responses.find((r) => r?.payload?.contentZone === placeholder.id);
      if (!hit) return; // no campaign qualified for this zone: no-match, Rule rows decide
      const tracking = {
        engine: 'salesforce-mcp',
        ...(hit.campaignId ? { campaignId: String(hit.campaignId) } : {}),
        ...(hit.campaignName ? { campaignName: String(hit.campaignName) } : {}),
        ...(hit.experienceId ? { experienceId: String(hit.experienceId) } : {}),
        ...(hit.experienceName ? { experienceName: String(hit.experienceName) } : {}),
        ...(hit.userGroup ? { userGroup: String(hit.userGroup) } : {}),
      };
      if (hit.userGroup === 'Control') {
        decisions[placeholder.id] = { control: true, tracking };
        return;
      }
      const { variant } = hit.payload;
      decisions[placeholder.id] = variant && placeholder.candidates.includes(variant)
        ? { variant, tracking }
        : { reason: 'invalid_choice', tracking };
    });
    return { decisions, ttl: 0 };
  }

  // PZN_API_KEY holds "<API token id>:<API token secret>" (wrangler secret).
  const headers = (env) => (env.PZN_API_KEY
    ? { authorization: `Basic ${btoa(env.PZN_API_KEY)}` } : {});

  return { mapRequest, mapResponse, headers };
}
