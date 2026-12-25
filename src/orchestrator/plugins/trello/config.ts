import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'trello',
  name: 'Trello',
  category: 'team',
  subCategory: 'task-management',
  label: 'Trello',
  hint: 'Visual board task management via MCP',
  skillName: 'trello-task-management',
  mcpServerKey: 'Trello',
  mcpConfig: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@delorenj/mcp-server-trello@1.8.1'],
    envFile: '${workspaceFolder}/.env',
  },
  authType: 'env-token',
  envVars: [
    {
      name: 'TRELLO_API_KEY',
      hint: 'Create at trello.com/app-key -> API Key',
    },
    {
      name: 'TRELLO_TOKEN',
      hint: 'Generate at trello.com/app-key -> Token (click "Generate a Token")',
    },
  ],
  agentToolMap: {
    'team-lead': [
      'trello/list_boards',
      'trello/get_lists',
      'trello/get_cards_by_list_id',
      'trello/get_card',
      'trello/add_card_to_list',
      'trello/update_card_details',
      'trello/move_card',
      'trello/create_checklist',
      'trello/add_checklist_item',
      'trello/add_comment',
    ],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#trello',
  officialDocs: 'https://developer.atlassian.com/cloud/trello/',
  mcpPackage: '@delorenj/mcp-server-trello',
  previousMcpConfigs: [
    {
      mcpConfig: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@delorenj/mcp-server-trello'],
        envFile: '${workspaceFolder}/.env',
      },
      envVars: [
        {
          name: 'TRELLO_API_KEY',
          hint: 'Create at trello.com/app-key -> API Key',
        },
        {
          name: 'TRELLO_TOKEN',
          hint: 'Generate at trello.com/app-key -> Token (click "Generate a Token")',
        },
      ],
    },
  ],
};
