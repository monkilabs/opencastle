import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'nextjs',
  name: 'Next.js',
  category: 'tech',
  subCategory: 'framework',
  label: 'Next.js',
  hint: 'React framework with App Router, Server Components, and MCP devtools',
  skillName: 'nextjs-framework',
  mcpServerKey: 'next-devtools',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', 'next-devtools-mcp@0.4.0'],
  },
  authType: 'none',
  envVars: [],
  // The server has no tool for errors or logs itself: `nextjs_index` finds the
  // running dev server and lists its tools (`get_errors`, `get_logs`, …), and
  // `nextjs_call` calls one of them.
  agentToolMap: {
    'developer': ['next-devtools/nextjs_index', 'next-devtools/nextjs_call'],
    'performance-expert': ['next-devtools/nextjs_index', 'next-devtools/nextjs_call'],
    'testing-expert': ['next-devtools/nextjs_index', 'next-devtools/nextjs_call'],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#nextjs',
  officialDocs: 'https://nextjs.org/docs',
  mcpPackage: 'next-devtools-mcp',
  previousMcpConfigs: [
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'next-devtools-mcp@latest'],
      },
      envVars: [],
    },
  ],
};
