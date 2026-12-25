import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'sentry',
  name: 'Sentry',
  category: 'tech',
  subCategory: 'observability',
  label: 'Sentry',
  hint: 'Error monitoring, performance tracing, and observability',
  skillName: 'sentry-monitoring',
  mcpServerKey: 'Sentry',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['@sentry/mcp-server@0.42.0'],
    envFile: '${workspaceFolder}/.env',
  },
  authType: 'env-token',
  envVars: [
    { name: 'SENTRY_ACCESS_TOKEN', hint: 'Create at Settings \u2192 Auth Tokens in sentry.io' },
  ],
  // By name, not `sentry/*`: that would add `execute_sentry_tool`, which runs
  // any of the server's other tools, deletes included.
  agentToolMap: {
    'developer': [
      'sentry/find_organizations', 'sentry/find_projects', 'sentry/search_issues',
      'sentry/search_events', 'sentry/get_sentry_resource',
      'sentry/analyze_issue_with_seer', 'sentry/update_issue',
    ],
    'devops-expert': [
      'sentry/find_organizations', 'sentry/find_projects', 'sentry/search_issues',
      'sentry/search_events',
    ],
    'security-expert': [
      'sentry/find_organizations', 'sentry/find_projects', 'sentry/search_issues',
      'sentry/search_events', 'sentry/get_sentry_resource',
    ],
  },
  docsUrl: null,
  officialDocs: 'https://docs.sentry.io/',
  mcpPackage: '@sentry/mcp-server',
  previousMcpConfigs: [
    // Without `envFile`, VS Code started the server with no token: the card
    // said to put SENTRY_ACCESS_TOKEN in .env, and nothing read it from there.
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['@sentry/mcp-server@0.42.0'],
      },
      envVars: [
        { name: 'SENTRY_ACCESS_TOKEN', hint: 'Create at Settings \u2192 Auth Tokens in sentry.io' },
      ],
    },
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['@sentry/mcp-server@latest'],
      },
      envVars: [
        { name: 'SENTRY_ACCESS_TOKEN', hint: 'Create at Settings \u2192 Auth Tokens in sentry.io' },
      ],
    },
  ],
};
