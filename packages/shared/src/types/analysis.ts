export type RiskLevel = 'error' | 'warning';

export interface Risk {
  level: RiskLevel;
  type: 'time_overlap' | 'insufficient_commute' | 'attraction_closed';
  message: string;
  nodeIds: string[];
}

export interface TripAnalysis {
  risks: Risk[];
  comfortScore: number | null;
}

export interface TripChecklistItem {
  key: string;
  title: string;
  description: string;
  done: boolean;
}

export interface TripOverview {
  completionPercent: number;
  pendingCount: number;
  riskCount: number;
  unresolvedCount: number;
  nodeCount: number;
  checklist: TripChecklistItem[];
}

export interface TripDerived {
  analysis: TripAnalysis;
  overview: TripOverview;
}

export type AnalysisResult = TripAnalysis;
