package Pitfall2_correct {
    part def Context{
    part environment {
        event occurrence evSend;
    }
    part droneSystem {
        event occurrence evReceive;
    }
    message of HeatEnergy
        from environment.evSend to droneSystem.evReceive;
    item def HeatEnergy;
    }
}