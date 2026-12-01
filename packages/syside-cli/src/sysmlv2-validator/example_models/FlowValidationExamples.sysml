package FlowValidationExample {

    action def GoodDecisionMerge {
        first start;

        then action monitor;

        then decide;
            if true then branchA;
            if false then branchB;

        action branchA;
        then mergeNode;

        action branchB;
        then mergeNode;

        merge mergeNode;
        then done;
    }

    action def GoodForkJoin {
        action prepare;
        then fork;
            then branchA;
            then branchB;
            then branchC;

        action branchA;
        then joinNode;

        action branchB;
        then joinNode;

        action branchC;
        then joinNode;

        join joinNode;
        then done;
    }

    action def BadMultipleOutgoing {
        action badSource;
        then badOut1;
        then badOut2;

        action badOut1;
        action badOut2;
    }

    action def BadMultipleIncoming {
        action badIn1;
        then badTarget;

        action badIn2;
        then badTarget;

        action badTarget;
    }
}