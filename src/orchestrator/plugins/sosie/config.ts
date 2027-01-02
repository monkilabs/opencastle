import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'sosie',
  name: 'Sosie',
  category: 'tech',
  subCategory: 'database',
  label: 'Sosie',
  hint: 'Databases and APIs read with every value faked',
  skillName: 'sosie-data',
  mcpServerKey: 'sosie',
  // It reads what a Sosie running on this machine serves. The developer starts
  // that one: this server holds no credentials, and asks for none.
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@sosie/cli@0.9.2', 'mcp'],
  },
  authType: 'none',
  envVars: [],
  agentToolMap: {
    'data-engineer': ['sosie/*'],
    'developer': ['sosie/*'],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#sosie',
  officialDocs: 'https://sosie.monkilabs.dev/docs/',
  mcpPackage: '@sosie/cli',
};
