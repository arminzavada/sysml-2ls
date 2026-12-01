package Pitfall3_faulty{
    part def Bicycle {
        part wheels [*];
        part frontWheel subsets wheels;
        part rearWheel subsets wheels;
    }
}