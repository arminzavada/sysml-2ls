% SysMLv2 Common Pitfalls Part 2

pred MyFlowEnd(F, End) <->
  FlowUsage(F),
  ParameterMembership(PM),
  Relationship::source(PM, F),
  Relationship::target(PM, End),
  EventOccurrenceUsage(End).

pred EndBase(End, Base) <->
  EventOccurrenceUsage(End),
  ReferenceSubsetting(RS),
  Subsetting::subsettingFeature(RS, End),
  Subsetting::subsettedFeature(RS, Base).

pred EndResolvesToEvent(End) <->
  EndBase(End, Ev),
  EventOccurrenceUsage(Ev)
;
  EndBase(End, Feat),
  Feature(Feat),
  FeatureChaining(FC),
  Relationship::source(FC, Feat),
  FeatureChaining::chainingFeature(FC, Ev),
  EventOccurrenceUsage(Ev).

error P2_MsgEndDirectlyOnPart(F, End, P) <->
  MyFlowEnd(F, End),
  EndBase(End, P),
  PartUsage(P).

error P2_MsgHasNonEventEnd(F, End) <->
  MyFlowEnd(F, End),
  !EndResolvesToEvent(End).