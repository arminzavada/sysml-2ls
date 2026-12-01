pred FlowContainerX(flow) <->
  ActionDefinition(flow)
;
  ActionUsage(flow),
  !TransitionUsage(flow).

pred SuccEdgeInFlowX(flow, Src, Tgt) <->
  FlowContainerX(flow),
  SuccessionAsUsage(S),
  Element::owner(S, flow),
  Relationship::source(S, Src),
  Relationship::target(S, Tgt).

pred ActionNodeInFlowX(flow, Node) <->
  SuccEdgeInFlowX(flow, Node, _)
;
  SuccEdgeInFlowX(flow, _, Node).

pred HasIncomingInFlowX(flow, Node) <->
  SuccEdgeInFlowX(flow, _, Node).

pred HasOutgoingInFlowX(flow, Node) <->
  SuccEdgeInFlowX(flow, Node, _).

pred StartLikeInFlowX(flow, Node) <->
  ActionNodeInFlowX(flow, Node),
  HasOutgoingInFlowX(flow, Node),
  !HasIncomingInFlowX(flow, Node).

pred DoneLikeInFlowX(flow, Node) <->
  ActionNodeInFlowX(flow, Node),
  HasIncomingInFlowX(flow, Node),
  !HasOutgoingInFlowX(flow, Node).

pred IsDirectOwnedInnerActionX(flow, Node) <->
  ActionUsage(Node),
  Element::owner(Node, flow).

pred LikelyStartNodeX(flow, Node) <->
  StartLikeInFlowX(flow, Node),
  !IsDirectOwnedInnerActionX(flow, Node).

pred LikelyDoneNodeX(flow, Node) <->
  DoneLikeInFlowX(flow, Node),
  !IsDirectOwnedInnerActionX(flow, Node).

error IdentifiedStartNode(flow, Node) <->
  LikelyStartNodeX(flow, Node).

error IdentifiedDoneNode(flow, Node) <->
  LikelyDoneNodeX(flow, Node).