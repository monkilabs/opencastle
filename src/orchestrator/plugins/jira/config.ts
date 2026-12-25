import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'jira',
  name: 'Jira',
  category: 'team',
  subCategory: 'task-management',
  label: 'Jira',
  hint: 'Atlassian issue tracking via Rovo MCP',
  skillName: 'jira-management',
  mcpServerKey: 'Jira',
  mcpConfig: {
    type: 'http',
    url: 'https://mcp.atlassian.com/v1/mcp',
  },
  authType: 'oauth',
  envVars: [],
  agentToolMap: {
    'team-lead': [
      'jira/searchJiraIssuesUsingJql', 'jira/getJiraIssue', 'jira/createJiraIssue',
      'jira/addCommentToJiraIssue', 'jira/getJiraProjectIssueTypesMetadata',
      'jira/getJiraIssueTypeMetaWithFields', 'jira/search',
      'jira/getConfluencePage', 'jira/searchConfluenceUsingCql',
      'jira/getAccessibleAtlassianResources',
    ],
  },
  docsUrl: 'https://www.opencastle.dev/docs/plugins#jira',
  officialDocs: 'https://developer.atlassian.com/cloud/jira/platform/',
};
