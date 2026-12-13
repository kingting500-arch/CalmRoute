export enum NodeType {
  TRANSPORT = 'TRANSPORT',
  ACCOMMODATION = 'ACCOMMODATION',
  ATTRACTION = 'ATTRACTION',
  DINING = 'DINING',
  FREE_TIME = 'FREE_TIME',
}

export const NodeTypeLabel: Record<NodeType, string> = {
  [NodeType.TRANSPORT]: '交通',
  [NodeType.ACCOMMODATION]: '住宿',
  [NodeType.ATTRACTION]: '景点',
  [NodeType.DINING]: '餐饮',
  [NodeType.FREE_TIME]: '自由活动',
};

export const NodeTypeColor: Record<NodeType, string> = {
  [NodeType.TRANSPORT]: '#D4E4F1',
  [NodeType.ACCOMMODATION]: '#E4D4E8',
  [NodeType.ATTRACTION]: '#D4E8D4',
  [NodeType.DINING]: '#F1E4D4',
  [NodeType.FREE_TIME]: '#ECECEC',
};
