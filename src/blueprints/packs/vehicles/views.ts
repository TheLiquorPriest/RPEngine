// UX §§4.1–4.4, 6.2, 6.6. All changes live in Fleet & Travel. Belongings
// and the story panels share its records but expose no vehicle editors.
import { workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "../economy-core/authoring";

const vehicle = pick("vehicleRecordId","Vehicle","vehicles:fleet_records");
const actor = pick("actorEntityId","Person","person");
const driver = pick("driverEntityId","Driver","person",false);
const board = form("boardPassenger","Board",[vehicle,actor,choice("role","Role",["driver","crew","passenger"])]);
const leave = form("disembarkPassenger","Disembark",[vehicle,actor]);
const cargo = form("stashInCompartment","Load cargo",[pick("compartmentId","Compartment","vehicles:compartments"),
  pick("itemEntityId","Item","item container"),pick("actorEntityId","Carried by","person",false)]);
const space = form("setCompartment","Manage cargo space",[
  vehicle,pick("compartmentId","Existing compartment","vehicles:compartments",false),words("label","Name"),
  numberField("capacityKg","Capacity in kilograms"),{kind:"toggle",key:"locked",label:"Locked"},
],{locked:false});
const vehicles = ledger({label:"Vehicle",placeLabel:"Location",fuelPct:"Fuel or charge (%)",conditionPct:"Condition (%)",statusLabel:"Status"},
  "No vehicles here","Registered vehicles appear here with their location and condition.");
const fleet = {tableId:"fleet_records",sortBy:"sortText",limit:25} as const;
const occupants = ledger({vehicleLabel:"Vehicle",label:"Person",role:"Role",placeLabel:"Location",status:"Trip status"},
  "No one aboard","Board a vehicle in Fleet & Travel to see the trip here.");

export const vehicleViews: Panel[] = [
  panel("fleet","Fleet & Travel","fleet_records",[
    metrics("Vehicles","Parked","People aboard"),vehicles,
    form("moveVehicle","Travel",[vehicle,driver,pick("destinationPlaceId","Destination","place"),
      numberField("distanceKm","Distance in kilometres"),numberField("fuelUsedPct","Fuel or charge required (%)",0,false,100)]),
  ],{audiences:workspaceAudiences,workspace:{id:"fleet",title:"Fleet & Travel",archetype:"ledger",query:"fleet",detailQuery:"selected"},
    queries:{fleet,selected:{tableId:"fleet_records",filters:{recordId:"$selectedId"}},
      total:{tableId:"fleet_records",aggregate:"count"},parked:{tableId:"fleet_records",aggregate:"count",filters:{statusKey:"parked"}},
      aboard:{tableId:"passengers",aggregate:"count",filters:{statusKey:"boarded"}}},
    $agg:{"Vehicles":"total","Parked":"parked","People aboard":"aboard"}}),
  panel("care","Fleet Management","fleet_records",[
    vehicles,
    form("refuelOrCharge","Refuel or charge",[vehicle,numberField("amountPct","Amount to add (%)")]),
    {type:"Accordion",summary:"Passenger arrivals",defaultOpen:false,children:[leave]},
    {type:"Accordion",summary:"Registration and cargo space",defaultOpen:false,children:[
      form("registerVehicle","Register a vehicle",[
        pick("vehicleEntityId","Vehicle","vehicle"),pick("ownerEntityId","Owner","person collective",false),
        pick("placeId","Current location","place",false),pick("interiorPlaceId","Mobile interior","place",false),
        words("label","Name"),words("vehicleClass","Vehicle type"),choice("propulsion","Power",["fuel","electric","hybrid","sail","animal","magical"]),
        numberField("fuelPct","Fuel or charge (%)",0,true,100),numberField("conditionPct","Condition (%)",0,true,100),
        numberField("passengerSeatCount","People aboard at capacity"),numberField("cargoCapacityKg","Cargo capacity in kilograms"),
        numberField("fuelCapacity","Full fuel or battery capacity",0,false),numberField("fuelPerKm","Use per kilometre",0,false),
        numberField("wearPerKm","Wear per kilometre (%)",0,false),numberField("cruiseSpeedKph","Speed in kilometres per hour",0,false),
        pick("useGrants","Permitted drivers","person",false,true),
      ]),
      space,
    ]},
    {type:"Accordion",summary:"Ownership, damage and repairs",defaultOpen:false,children:[
      form("serviceVehicle","Manage vehicle",[vehicle,choice("action","Change",["purchase","repair","damage","seize"]),
        pick("buyerEntityId","Buyer","person collective",false),numberField("amountPct","Damage or repair (%)",0,false),words("note","Note",false)]),
    ]},
  ],{queries:{entries:fleet}}),
  panel("cargo","Cargo spaces","compartments",[
    ledger({label:"Compartment",itemLabel:"Contents",loadKg:"Load in kilograms",capacityKg:"Capacity in kilograms",lockLabel:"Access"},
      "No cargo spaces","Choose a vehicle and add a compartment."),cargo],{audiences:workspaceAudiences}),
  panel("passengers","People aboard","passengers",[occupants,board],{audiences:workspaceAudiences,
    queries:{entries:{tableId:"passengers",sortBy:"sortText",limit:25,filters:{statusKey:"boarded"}}}}),
  panel("owned","Owned Vehicles","fleet_records",[
    vehicles,{type:"Callout",title:"Open in Fleet & Travel ↗",body:"Manage passengers, cargo and travel in World Systems.",tone:"info"},
  ],{audiences:["gm_steward","pov_actor","author_horizon"],workspace:{id:"owned",archetype:"ledger",query:"owned"},
    queries:{owned:fleet},readOnlyCopy:"Open in Fleet & Travel ↗"}),
  panel("aboard","On board","passengers",[occupants],{
    hostSlot:"play.pov.folio",audiences:["pov_actor"],
    queries:{entries:{tableId:"passengers",filters:{ownerEntityId:"$selectedId",statusKey:"boarded"},limit:25}}}),
  panel("vehicle","Vehicle","fleet_records",[vehicles],{
    hostSlot:"wiki.entity.infobox",audiences:["pov_actor","gm_steward","author_horizon"],entityKindFilter:"vehicle",
    queries:{entries:{...fleet,filters:{targetEntityId:"$selectedId"}}}}),
];
