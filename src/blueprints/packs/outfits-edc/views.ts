// UX §§4.1–4.4 and 6.2. Belongings owns both editors. The folio and
// dossier show the selected person's layers and active everyday items.
import { castAudiences as workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "../economy-core/authoring";

const owner = pick("ownerEntityId","Wearer","person");
const garment = pick("garmentId","Clothing","outfits-edc:garments");
const condition = choice("condition","Condition",["pristine","worn","damaged","ruined"]);
const layers = ledger({label:"Clothing",slotLabel:"Position",layerOrder:"Layer",condition:"Condition",
  concealmentLabel:"Visibility",wearStatus:"Use"},"No clothing here","Add garments from Belongings to arrange their layers.");
const entries = {tableId:"garments",sortBy:"sortNum",limit:25} as const;
const daily = ledger({title:"Set",itemLabel:"Items",currentCarryGrams:"Weight in grams",maxCarryGrams:"Limit in grams",selection:"Use"},
  "No saved sets","Choose the things to wear and carry together.");
daily.rowAction={recordArg:"loadoutId",when:{field:"selection",equals:"Saved"},
  button:{type:"ActionButton",label:"Swap outfit",verb:"switchActiveLoadout",variant:"primary",audience:"gm_steward",
    confirm:{title:"Swap outfit?",body:"Wear this set and put away anything it replaces."}}};
function wardrobe(hostSlot: Panel["hostSlot"],specId: string): Panel {
  const filters={ownerEntityId:"$selectedId",statusKey:"Wearing"};
  return panel(specId,"Clothing & Everyday Carry","garments",[
    metrics("Layers worn","Warmth"),layers,
    {type:"KeyValueList",entries:[{label:"Active set",value:"—"},{label:"Carrying",value:"—"},{label:"Weight in grams",value:"—"}]},
  ],{hostSlot,audiences:hostSlot==="play.pov.folio" ? ["pov_actor"] : ["pov_actor","gm_steward","author_horizon"],
    workspace:{archetype:"dossier",id:specId,query:"entries"},
    queries:{entries:{...entries,filters},count:{tableId:"garments",aggregate:"count",filters},
      warmth:{tableId:"garments",aggregate:"sum",field:"numB",filters},
      active:{tableId:"edc_loadouts",filters:{ownerEntityId:"$selectedId",statusKey:"Active"}}},
    $agg:{"Layers worn":"count","Warmth":"warmth"},
    $bind:{"Active set":"active.title","Carrying":"active.itemLabel","Weight in grams":"active.currentCarryGrams"}});
}

export const outfitViews: Panel[] = [
  panel("layers","Outfits & Layers","garments",[
    {type:"ComparisonSplit",leftLabel:"Clothing",rightLabel:"Wardrobe care",rightVeilOpenOnly:true,
      left:[layers],right:[
        {type:"Accordion",summary:"Add clothing or record wear",defaultOpen:false,children:[
          form("registerGarment","Add clothing",[
            pick("itemEntityId","Item","item container"),owner,words("label","Name"),
            choice("slot","Position",["head","outer","mid","base","hands","legs","feet","accessory","holster bag"]),
            numberField("layerOrder","Layer from the inside"),condition,choice("concealment","Visibility",["visible","under layer","hidden"]),
            numberField("warmthRating","Warmth"),
          ],{condition:"pristine",concealment:"visible"}),
          form("updateItemCondition","Update condition",[garment,condition]),
        ]},
      ],deltaSummary:"Clothing is listed from the innermost layer out."},
    form("wearOrRemoveGarment","Change clothing",[garment,choice("action","Change",["wear","remove"])]),
  ],{audiences:workspaceAudiences,workspace:{id:"layers",archetype:"dossier",query:"garments"},queries:{garments:entries}}),
  panel("loadouts","Outfit presets","edc_loadouts",[
    daily,form("saveEdcLoadout","Save a loadout",[
      pick("loadoutId","Existing set","outfits-edc:edc_loadouts",false),owner,words("title","Set name"),
      pick("itemEntityIds","Clothing and equipment","item container",true,true),
      numberField("maxCarryGrams","Carry limit in grams"),words("notes","Notes",false),{kind:"toggle",key:"isActive",label:"Wear now"},
    ]),
  ],{audiences:workspaceAudiences}),
  wardrobe("play.pov.folio","worn"),wardrobe("cast.dossier.tab","wardrobe"),
];
