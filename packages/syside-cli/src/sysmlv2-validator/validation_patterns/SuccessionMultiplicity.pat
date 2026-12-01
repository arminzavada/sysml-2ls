pred SuccessionEndHasExplicitMultiplicity(E) <->
  ReferenceUsage(E),
  Feature(F),
  Element::owner(F, E),
  MultiplicityRange(MR),
  Element::owner(MR, F).

pred SuccessionHasAnyExplicitEndMultiplicity(S) <->
  SuccessionAsUsage(S),
  ReferenceUsage(E),
  Element::owner(E, S),
  SuccessionEndHasExplicitMultiplicity(E).

pred SuccessionHasNoExplicitEndMultiplicity(S) <->
  SuccessionAsUsage(S),
  !SuccessionHasAnyExplicitEndMultiplicity(S).

pred SuccessionHasOneEndWithoutExplicitMultiplicity(S) <->
  SuccessionAsUsage(S),
  ReferenceUsage(E1),
  ReferenceUsage(E2),
  Element::owner(E1, S),
  Element::owner(E2, S),
  E1 != E2,
  SuccessionEndHasExplicitMultiplicity(E1),
  !SuccessionEndHasExplicitMultiplicity(E2).

error SuccessionUsageHasNoExplicitEndMultiplicity(S) <->
  SuccessionHasNoExplicitEndMultiplicity(S).

error SuccessionUsageHasOneEndWithoutExplicitMultiplicity(S) <->
  SuccessionHasOneEndWithoutExplicitMultiplicity(S).