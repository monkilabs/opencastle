import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'stripe',
  name: 'Stripe',
  category: 'tech',
  subCategory: 'payments',
  label: 'Stripe',
  hint: 'Payments, billing, and financial infrastructure',
  skillName: 'stripe-payments',
  mcpServerKey: 'Stripe',
  mcpConfig: {
    type: 'http',
    url: 'https://mcp.stripe.com',
  },
  authType: 'oauth',
  envVars: [],
  // By name, not `stripe/*`: that would add the tools that move money
  // (`send_money`, `transfer_money`) and let the read-only agents write.
  agentToolMap: {
    'developer': [
      'stripe/stripe_api_search', 'stripe/stripe_api_details',
      'stripe/stripe_api_read', 'stripe/stripe_api_write',
      'stripe/search_stripe_documentation',
    ],
    'data-engineer': [
      'stripe/stripe_api_search', 'stripe/stripe_api_details',
      'stripe/stripe_api_read',
    ],
    'security-expert': [
      'stripe/get_stripe_account_info', 'stripe/stripe_api_search',
      'stripe/stripe_api_details', 'stripe/stripe_api_read',
      'stripe/search_stripe_documentation',
    ],
    'devops-expert': [
      'stripe/get_stripe_account_info', 'stripe/stripe_api_search',
      'stripe/stripe_api_details', 'stripe/stripe_api_read',
      'stripe/search_stripe_documentation',
    ],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#stripe',
  officialDocs: 'https://docs.stripe.com/',
  mcpPackage: undefined,
};
