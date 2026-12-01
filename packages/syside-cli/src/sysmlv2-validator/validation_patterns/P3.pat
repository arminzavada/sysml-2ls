% SysMLv2 Common Pitfalls Part 3

pred HasMultiplicityRange(U, MR) <->
  PartUsage(U),
  MultiplicityRange(MR),
  Element::owner(MR, U).

pred HasNoMultiplicityRange(U) <->
  PartUsage(U),
  !HasMultiplicityRange(U, _).

pred Subsets(U, V, S) <->
  PartUsage(U),
  PartUsage(V),
  Subsetting(S),
  Subsetting::subsettingFeature(S, U),
  Subsetting::subsettedFeature(S, V).

error P3_SubsettingUsageNoExplicitMultiplicity(U, V) <->
  Subsets(U, V, _),
  HasNoMultiplicityRange(U).