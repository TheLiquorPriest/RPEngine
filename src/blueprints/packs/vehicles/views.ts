// UX §§4.1–4.4, 6.2, 6.6. All changes live in Fleet & Travel. Belongings
// and the story panels share its records but expose no vehicle editors.
import { ledger, panel, type Panel } from "../economy-core/authoring";

const vehicles = ledger({label:"Vehicle",placeLabel:"Location",fuelPct:"Fuel or charge (%)",conditionPct:"Condition (%)",statusLabel:"Status"},
  "No vehicles here","Registered vehicles appear here with their location and condition.");
const fleet = {tableId:"fleet_records",sortBy:"sortText",limit:25} as const;

export const vehicleViews: Panel[] = [
  panel("owned","Owned Vehicles","fleet_records",[
    vehicles,{type:"Callout",title:"Open in Fleet & Travel ↗",body:"Manage passengers, cargo and travel in World Systems.",tone:"info"},
  ],{audiences:["gm_steward","pov_actor","author_horizon"],workspace:{id:"owned",archetype:"ledger",query:"owned"},
    queries:{owned:fleet},readOnlyCopy:"Open in Fleet & Travel ↗"}),
  panel("vehicle","Vehicle","fleet_records",[vehicles],{
    hostSlot:"wiki.entity.infobox",audiences:["pov_actor","gm_steward","author_horizon"],entityKindFilter:"vehicle",
    queries:{entries:{...fleet,filters:{targetEntityId:"$selectedId"}}}}),
];
