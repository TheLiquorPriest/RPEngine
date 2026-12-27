// CORE §§3.3, 9.3 and UX §§4.3, 6.2. Outfit records describe the same
// physical items that appear under Belongings, including bags worn as layers.
import { arr, bool, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, natural, verb } from "../economy-core/authoring";
import { officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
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

const possession = {ownerEntityId:text,itemEntityId:text};
const link = obj({...possession,parentEntityId:text,slot:oneOf(["worn","ready","stowed"]),lastCheckedTurnSeq:natural,
  restSpot:bool()});
const provenance = obj({...possession,entryId:text,note:text,recordedTurnSeq:natural});
const possessionRefs = [entity("ownerEntityId","cascade"),entity("itemEntityId","cascade")];

const itemAuthority = {
  authorityTargets: [{ arg: "itemEntityId" }],
  authorityTargetResolvers: [{ arg: "itemEntityId" }],
} as const;

const outfitsEdcV54 = { studioBindings: STUDIO_BINDINGS } as const;

export const outfitsEdcV53Meta: PackV53Meta = {
  workspaceAppId: "belongings-wardrobe", suiteId: "material_economy",
  v54: outfitsEdcV54,
  declarations: outfitsEdcV54,
  verbAuthority: {
    swap_outfit_preset: {
      authorityTargets: [{ arg: "loadoutId", tableId: "edc_loadouts" }],
      authorityTargetResolvers: [{ arg: "loadoutId", blueprintId: "outfits-edc", tableId: "edc_loadouts", lookupMode: "record_id" }],
    },
    transfer_item_between_containers: {
      authorityGrant: "property_access",
      authorityTargets: [{ arg: "toContainerId" }, { arg: "fromContainerId" }],
      authorityTargetResolvers: [
        { arg: "toContainerId", alternateGrants: ["property_access", "fleet_dispatch"] },
        { arg: "fromContainerId", alternateGrants: ["property_access", "fleet_dispatch"] },
      ],
    },
    equip_or_stow_edc: itemAuthority,
    put_away_at_rest_spot: {
      authorityGrant: "property_access",
      authorityTargets: [{ arg: "restSpotContainerId" }],
      authorityTargetResolvers: [{ arg: "restSpotContainerId" }],
    },
    annotate_provenance: itemAuthority,
  },
  epistemicLenses: ["presumed_still_there"], povAuthorityGrants: ["property_access", "fleet_dispatch"],
  hostEngines: ["WorkspaceShell", "TransferAndSlotBoard"],
  artifactContracts: [],
  mapOverlayProjections: [],
  pressureEmitters: [],
};
export { outfitsEdcV53Meta as v53Meta };

export const outfitsEdcBlueprint = definePackV54({
  id:"outfits-edc",semver:"2.2.0",dependencies:[],title:"Outfits & Everyday Carry",
  description:"Arrange clothing in layers and save the items to carry together.",
  defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
  components:[],relations:[],archetypes:[],guidanceFragments:guidanceFragments("outfits-edc"),guestSource:guestTools+officeAuthorityGuestHelper+wardrobe,
  tables:[
    defineBlueprintTable({tableId:"item_provenance",schema:provenance,uniqueBy:"entryId",refs:possessionRefs,
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"itemEntityId",sortNum:"recordedTurnSeq",sortText:"note"}}),
    defineBlueprintTable({tableId:"container_links",schema:link,uniqueBy:["ownerEntityId","itemEntityId"],
      refs:[...possessionRefs,entity("parentEntityId","cascade")],
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"itemEntityId",parentRecordId:"parentEntityId",
        statusKey:"slot",sortNum:"lastCheckedTurnSeq"}}),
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
    povVerb("swap_outfit_preset","Change outfits","Put on an available set and stow the previous layers.",
      {loadoutId:text},loadout),
    povVerb("transfer_item_between_containers","Move an item","Move an item between two accessible containers.",
      {itemEntityId:text,fromContainerId:text,toContainerId:text},link),
    povVerb("equip_or_stow_edc","Ready or stow","Keep an item ready, put on a layer or pack it away.",
      {itemEntityId:text,action:oneOf(["equip","stow"])},link),
    povVerb("put_away_at_rest_spot","Put away","Leave a carried item in storage at this stop.",
      {itemEntityId:text,restSpotContainerId:text},link),
    povVerb("annotate_provenance","Add a note","Remember how a belonging came into your possession.",
      {itemEntityId:text,note:text},provenance),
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
  viewSpecs: [...outfitViews, ...packViews("outfits-edc")],
}, outfitsEdcV53Meta);
