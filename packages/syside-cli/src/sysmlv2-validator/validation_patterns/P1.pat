% SysMLv2 Common Pitfalls Part 1

pred IsStructuralUsage(U) <->
  PartUsage(U)
;
  ItemUsage(U)
;
  AttributeUsage(U)
;
  PortUsage(U).

error P1_PackageLevelStructuralUsage(Pkg, U) <->
  Package(Pkg),
  IsStructuralUsage(U),
  Element::owner(U, Pkg).