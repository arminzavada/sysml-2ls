pred FlowContainer(flow) <->
  ActionDefinition(flow)
;
  ActionUsage(flow).

pred SuccEdgeInFlow(flow, S, Src, Tgt) <->
  FlowContainer(flow),
  SuccessionAsUsage(S),
  Element::owner(S, flow),
  Relationship::source(S, Src),
  Relationship::target(S, Tgt).

pred HasMultipleOutgoing(flow, Src) <->
  SuccEdgeInFlow(flow, S1, Src, T1),
  SuccEdgeInFlow(flow, S2, Src, T2),
  S1 != S2,
  T1 != T2.

pred HasMultipleIncoming(flow, Tgt) <->
  SuccEdgeInFlow(flow, S1, Src1, Tgt),
  SuccEdgeInFlow(flow, S2, Src2, Tgt),
  S1 != S2,
  Src1 != Src2.

pred AllowsMultipleOutgoing(Node) <->
  DecisionNode(Node)
;
  ForkNode(Node).

pred AllowsMultipleIncoming(Node) <->
  MergeNode(Node)
;
  JoinNode(Node).

error MultipleOutgoingOnNonControlNode(flow, Src) <->
  HasMultipleOutgoing(flow, Src),
  !AllowsMultipleOutgoing(Src).

error MultipleIncomingOnNonControlNode(flow, Tgt) <->
  HasMultipleIncoming(flow, Tgt),
  !AllowsMultipleIncoming(Tgt).