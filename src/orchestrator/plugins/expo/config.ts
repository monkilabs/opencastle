import type { PluginConfig } from '../types.js';

export const config: PluginConfig = {
  id: 'expo',
  name: 'Expo',
  category: 'tech',
  subCategory: 'framework',
  label: 'Expo',
  hint: 'React Native framework with EAS builds and OTA updates',
  skillName: 'expo-development',
  mcpServerKey: 'Expo',
  mcpConfig: {
    type: 'http',
    url: 'https://mcp.expo.dev/mcp',
  },
  authType: 'oauth',
  envVars: [],
  // By name, not `expo/*`: that would add tools that start paid builds, submit
  // them and answer store reviews.
  agentToolMap: {
    'developer': ['expo/search_documentation', 'expo/read_documentation'],
    'testing-expert': ['expo/automation_take_screenshot', 'expo/automation_tap', 'expo/automation_find_view'],
  },
  docsUrl: null,
  officialDocs: 'https://docs.expo.dev/',
};
