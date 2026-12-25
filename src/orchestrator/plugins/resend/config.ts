import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'resend',
  name: 'Resend',
  category: 'tech',
  subCategory: 'email',
  label: 'Resend',
  hint: 'Transactional email API with React templates',
  skillName: 'resend-email',
  mcpServerKey: 'Resend',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', 'resend-mcp@2.24.0'],
    envFile: '${workspaceFolder}/.env',
  },
  authType: 'env-token',
  envVars: [
    {
      name: 'RESEND_API_KEY',
      hint: 'Generate at resend.com → API Keys',
    },
  ],
  // By name, not `resend/*`: each agent gets the part of Resend it works on.
  agentToolMap: {
    'developer': [
      'resend/send-email', 'resend/send-batch-emails', 'resend/get-email',
      'resend/list-emails', 'resend/cancel-email', 'resend/update-email',
    ],
    'devops-expert': [
      'resend/create-domain', 'resend/list-domains', 'resend/get-domain',
      'resend/verify-domain', 'resend/update-domain', 'resend/remove-domain',
      'resend/create-api-key', 'resend/list-api-keys', 'resend/remove-api-key',
      'resend/create-webhook', 'resend/list-webhooks', 'resend/get-webhook',
      'resend/update-webhook', 'resend/remove-webhook',
    ],
    'data-engineer': [
      'resend/create-contact', 'resend/list-contacts', 'resend/get-contact',
      'resend/update-contact', 'resend/remove-contact',
      'resend/create-broadcast', 'resend/list-broadcasts', 'resend/get-broadcast',
      'resend/send-broadcast',
    ],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#resend',
  officialDocs: 'https://resend.com/docs',
  mcpPackage: 'resend-mcp',
  previousMcpConfigs: [
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'resend-mcp'],
        envFile: '${workspaceFolder}/.env',
      },
      envVars: [
        {
          name: 'RESEND_API_KEY',
          hint: 'Generate at resend.com → API Keys',
        },
      ],
    },
  ],
};
