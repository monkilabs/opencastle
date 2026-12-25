import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'teams',
  name: 'Microsoft Teams',
  category: 'team',
  subCategory: 'notifications',
  label: 'Microsoft Teams',
  hint: 'Agent notifications via Teams channels',
  skillName: 'teams-notifications',
  mcpServerKey: 'Teams',
  mcpConfig: {
    type: 'http',
    url: 'https://agent365.svc.cloud.microsoft/agents/tenants/${input:tenant_id}/servers/mcp_TeamsServer',
  },
  authType: 'oauth',
  envVars: [],
  agentToolMap: {
    'team-lead': [
      'teams/mcp_graph_chat_createChat', 'teams/mcp_graph_chat_listChats',
      'teams/mcp_graph_chat_getChat', 'teams/mcp_graph_chat_postMessage',
      'teams/mcp_graph_chat_listChatMessages', 'teams/mcp_graph_chat_getChatMessage',
      'teams/mcp_graph_teams_listTeams', 'teams/mcp_graph_teams_listChannels',
      'teams/mcp_graph_teams_getChannel', 'teams/mcp_graph_teams_postChannelMessage',
      'teams/mcp_graph_teams_replyToChannelMessage', 'teams/mcp_graph_teams_listChannelMessages',
    ],
    'devops-expert': [
      'teams/mcp_graph_chat_postMessage', 'teams/mcp_graph_chat_listChats',
      'teams/mcp_graph_teams_listTeams', 'teams/mcp_graph_teams_listChannels',
      'teams/mcp_graph_teams_postChannelMessage', 'teams/mcp_graph_teams_replyToChannelMessage',
      'teams/mcp_graph_teams_listChannelMessages',
    ],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#teams',
  officialDocs: 'https://learn.microsoft.com/en-us/microsoftteams/',
  mcpInputs: [
    {
      id: 'tenant_id',
      type: 'promptString',
      description: 'Microsoft Entra tenant ID (GUID)',
    },
  ],
};
