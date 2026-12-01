% SysMLv2 Common Pitfalls Part 4

pred FlowContainer(flow) <->
  ActionDefinition(flow)
;
  ActionUsage(flow).

pred SuccTargetInFlow(flow, Src, Tgt) <->
  FlowContainer(flow),
  SuccessionAsUsage(S),
  Element::owner(S, flow),
  ActionUsage(Src),
  ActionUsage(Tgt),
  Relationship::source(S, Src),
  Relationship::target(S, Tgt).

pred HasOutgoingInFlow(flow, Node) <->
  SuccTargetInFlow(flow, Node, _).

pred IsNonControlAction(Node) <->
  ActionUsage(Node),
  !DecisionNode(Node),
  !ForkNode(Node),
  !MergeNode(Node),
  !JoinNode(Node).

pred P4_ThenTrapSource(flow, Src) <->
  IsNonControlAction(Src),

  SuccTargetInFlow(flow, Src, T1),
  SuccTargetInFlow(flow, Src, T2),
  T1 != T2,

  IsNonControlAction(T1),
  IsNonControlAction(T2),

  !HasOutgoingInFlow(flow, T1),
  !HasOutgoingInFlow(flow, T2).

error P4_ThenTrapStarFromSingleSource(flow, Src) <->
  P4_ThenTrapSource(flow, Src).