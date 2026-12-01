action SuccessionMultiplicityTest {
    action step1;
    action step2;
    action step3;
    action step4;

    succession defaultStartToStep1
        first start
        then step1;

    succession explicitTargetOnly
        first step1
        then [1..1] step2;

    succession explicitSourceOnly
        first [0..*] step2
        then step3;

    succession explicitBothEnds
        first [0..1] step3
        then [2..2] step4;
}