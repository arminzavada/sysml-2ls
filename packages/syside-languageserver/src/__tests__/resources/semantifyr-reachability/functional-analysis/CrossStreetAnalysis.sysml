package CrossStreetAnalysis {
    doc /* UC1's context: the pedestrian and the signal system, connected by an interface. */

    part def CrossStreetContext {
        doc /* The modelled environment of the crossing. */
        part pedestrian : Environment::Pedestrian;
        part system : SignalSystem::SignalSystem;

        interface pedestrian.signals to system.pedestrian;
    }
}
