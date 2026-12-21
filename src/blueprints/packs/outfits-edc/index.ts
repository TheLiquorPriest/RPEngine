// CORE §§3.3, 9.3 and UX §§4.3, 6.2. Outfit records describe the same
// physical items that appear under Belongings, including bags worn as layers.
import { arr, bool, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { entity, guestTools, integer, natural, verb } from "../economy-core/authoring";
import { wardrobe } from "./wardrobe";
import { outfitViews } from "./views";
import { guidanceFragments } from "../sheets/authoring";

const condition = oneOf(["pristine","worn","damaged","ruined"]);
const concealment = oneOf(["visible","under_layer","hidden"]);
const garmentFields = {
  itemEntityId:text,ownerEntityId:text,slot:oneOf(["head","outer","mid","base","hands","legs","feet","accessory","holster_bag"]),
  layerOrder:natural,condition,concealment,warmthRating:integer,label:text,
};
const garment = obj({...garmentFields,garmentId:text,isWorn:bool(),wearStatus:text,slotLabel:text,concealmentLabel:text});
const setFields = {
  ownerEntityId:text,title:text,itemEntityIds:arr(text,{uniqueItems:true,minItems:1}),maxCarryGrams:natural,notes:opt(str()),
};
const loadout = obj({...setFields,loadoutId:text,isActive:bool(),currentCarryGrams:natural,selection:text,itemLabel:text});

export const outfitsEdcBlueprint = defineBlueprint({
  id:"outfits-edc",semver:"2.0.0",dependencies:[],title:"Outfits & Everyday Carry",
  description:"Arrange clothing in layers and save the items to carry together.",
  defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
  components:[],relations:[],archetypes:[],guidanceFragments:guidanceFragments("outfits-edc"),guestSource:guestTools+wardrobe,
  tables:[
    defineBlueprintTable({tableId:"garments",schema:garment,uniqueBy:"itemEntityId",
      indexMap:{ownerEntityId:"ownerEntityId",parentRecordId:"itemEntityId",targetEntityId:"itemEntityId",
        sortNum:"layerOrder",numB:"warmthRating",sortText:"label",statusKey:"wearStatus"},
      refs:[entity("itemEntityId","cascade"),entity("ownerEntityId")],omnibarIndex:{label:"label",subtitle:"slotLabel"}}),
    defineBlueprintTable({tableId:"edc_loadouts",schema:loadout,uniqueBy:"loadoutId",
      indexMap:{ownerEntityId:"ownerEntityId",parentRecordId:"ownerEntityId",statusKey:"selection",tags:"itemEntityIds",
        sortNum:"currentCarryGrams",numB:"maxCarryGrams",sortText:"title"},
      refs:[entity("ownerEntityId","cascade")],omnibarIndex:{label:"title",subtitle:"selection"}}),
  ],
  verbs:[
    verb("registerGarment","Add clothing","Link an item to its layer, fit, condition and warmth.",
      obj({...garmentFields,garmentId:opt(text),slot:union([garmentFields.slot,lit("holster bag")]),
        concealment:union([concealment,lit("under layer")])}),garment),
    verb("wearOrRemoveGarment","Change clothing","Wear an available layer or put it back in storage.",
      obj({garmentId:text,action:oneOf(["wear","remove"]),concealment:opt(concealment)}),garment),
    verb("saveEdcLoadout","Save a loadout","Weigh a set of items and save it for this person.",
      obj({...setFields,loadoutId:opt(text),isActive:opt(bool())}),loadout),
    verb("switchActiveLoadout","Swap outfit","Check custody, fit and weight before changing the active set.",
      obj({loadoutId:text}),loadout),
    verb("updateItemCondition","Update condition","Record damage, wear or repairs.",obj({garmentId:text,condition}),garment),
  ],
  hooks:[],
  extendsWorkspace:{
    target:"kernel:belongings",tableId:"garments",query:"garments",
    subTabs:[{key:"outfits-edc.layers",label:"Outfits & Layers",specId:"layers"},
      {key:"outfits-edc.sets",label:"EDC Loadouts",specId:"loadouts"}],
    joinedColumns:[{key:"outfits-edc.condition",label:"Condition",field:"condition",query:"garments",sortable:false},
      {key:"outfits-edc.concealment",label:"Concealment",field:"concealmentLabel",query:"garments",sortable:false}],
  },
  viewSpecs:outfitViews,
});
