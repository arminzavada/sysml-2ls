package Pitfall2_faulty {
  part def Context {
    part environment;
    part droneSystem;
    message of HeatEnergy
        from environment to droneSystem;
    item def HeatEnergy;
  }
}