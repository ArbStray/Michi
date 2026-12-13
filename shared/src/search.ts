export interface NodeGroupedSnippet {
  messageId: string;
  role: 'user' | 'assistant';
  snippet: string;
}

export interface NodeGroupedResult {
  nodeId: string;
  nodeTitle: string | null;
  workspaceId: string;
  workspaceName: string;
  treeId: string | null;
  lastMessageAt: number;
  totalMatches: number;
  breadcrumb: string[];
  snippets: NodeGroupedSnippet[];
}

export interface NodeGroupedSearchResponse {
  results: NodeGroupedResult[];
  totalNodes: number;
}
