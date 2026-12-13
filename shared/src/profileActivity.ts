export interface ProfileActivityDay {
  dateKey: string;
  nodes: number;
  branches: number;
  messages: number;
}

export interface ProfileActivitySnapshot {
  totalNodes: number;
  totalThreads: number;
  totalBranches: number;
  totalMessages: number;
  days: ProfileActivityDay[];
}
