import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'coolify',
  name: 'Coolify',
  category: 'tech',
  subCategory: 'deployment',
  label: 'Coolify',
  hint: 'Self-hosted PaaS — deploy apps, databases, and services',
  skillName: 'coolify-deployment',
  mcpServerKey: 'Coolify',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@masonator/coolify-mcp@3.7.0'],
    envFile: '${workspaceFolder}/.env',
  },
  authType: 'env-token',
  envVars: [
    { name: 'COOLIFY_ACCESS_TOKEN', hint: 'Generate in Coolify Settings → API' },
    { name: 'COOLIFY_BASE_URL', hint: 'Your Coolify instance URL (e.g. https://coolify.example.com)' },
  ],
  // By name, not `coolify/*`: that would add `stop_all_apps` and `private_keys`.
  agentToolMap: {
    'developer': [
      'coolify/list_applications', 'coolify/get_application',
      'coolify/application_logs', 'coolify/deploy',
    ],
    'devops-expert': [
      'coolify/get_infrastructure_overview', 'coolify/diagnose_app',
      'coolify/diagnose_server', 'coolify/find_issues', 'coolify/control',
      'coolify/deploy', 'coolify/restart_project_apps',
    ],
  },
  docsUrl: null,
  officialDocs: 'https://coolify.io/docs',
  mcpPackage: '@masonator/coolify-mcp',
  previousMcpConfigs: [
    // Without `envFile`, VS Code started the server with neither variable.
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@masonator/coolify-mcp@3.7.0'],
      },
      envVars: [
        { name: 'COOLIFY_ACCESS_TOKEN', hint: 'Generate in Coolify Settings → API' },
        { name: 'COOLIFY_BASE_URL', hint: 'Your Coolify instance URL (e.g. https://coolify.example.com)' },
      ],
    },
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@masonator/coolify-mcp'],
      },
      envVars: [
        { name: 'COOLIFY_ACCESS_TOKEN', hint: 'Generate in Coolify Settings → API' },
        { name: 'COOLIFY_BASE_URL', hint: 'Your Coolify instance URL (e.g. https://coolify.example.com)' },
      ],
    },
  ],
};
