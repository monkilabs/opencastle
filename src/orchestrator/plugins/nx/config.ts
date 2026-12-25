import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'nx',
  name: 'NX',
  category: 'tech',
  subCategory: 'codebase-tool',
  label: 'NX',
  hint: 'Monorepo build system',
  skillName: 'nx-workspace',
  mcpServerKey: 'Nx',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['--no', 'nx', 'mcp'],
  },
  authType: 'none',
  envVars: [],
  // The whole server: `nx mcp` hides `nx_workspace` and its like by default, so
  // the names listed here were tools it did not offer. It only reads the
  // workspace; the one tool that acts is for a fix Nx Cloud proposed.
  agentToolMap: {
    'architect': ['nx/*'],
    'developer': ['nx/*'],
    'devops-expert': ['nx/*'],
    'performance-expert': ['nx/*'],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#nx',
  officialDocs: 'https://nx.dev/getting-started/intro',
  previousMcpConfigs: [
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['nx', 'mcp'],
      },
      envVars: [],
    },
  ],
};
