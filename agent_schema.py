"""Strict authoring schema; server validation remains authoritative for cross-block rules."""
from custom_home import APPEARANCE_FIELDS, BLOCK_TYPES, ICON_BUTTON_NAMES

def document_schema(appearance):
    def string(n): return {"type":"string","maxLength":n}
    def enum(*v): return {"type":"string","enum":list(v)}
    def number(a,b,kind="integer"): return {"type":kind,"minimum":a,"maximum":b}
    def obj(props,required=()): return {"type":"object","properties":props,"required":list(required),"additionalProperties":False}
    def arr(items,n,minimum=0): return {"type":"array","items":items,"maxItems":n,"minItems":minimum}
    color={"type":"string","pattern":"^#[0-9a-fA-F]{6}$"}
    url=string(2048)
    icon=enum(*ICON_BUTTON_NAMES)
    optional_icon=enum("",*ICON_BUTTON_NAMES)
    boolean={"type":"boolean"}
    common={"tone":enum("plain","soft","accent","dark","white","custom","page","navigation","secondary"),
        "align":enum("left","center","right"),"width":enum("normal","wide"),
        "editor_name":string(100),"background":color,"foreground":color}
    media={"url":url,"alt":string(500),"caption":string(500)}
    fields={
        "section":{"children":arr({"$ref":"#/$defs/block"},80),"image":url,
            "svg_url":{"type":"string","pattern":"^(/static/images/friperi-section-[0-9a-f]{32}\\.svg)?$"},
            "anchor":{"type":"string","maxLength":80,"pattern":"^([A-Za-z][A-Za-z0-9_-]*)?$"}},
        "heading":{"text":string(500),"level":enum("h1","h2","h3"),"accent":string(160)},
        "text":{"html":string(20000)},
        "legacy_html":{"html":string(500000)},
        "list":{"items":arr(string(2000),100),"ordered":boolean},
        "table":{"rows":arr(arr(string(1000),8,1),30),"caption":string(500),"header":boolean,
            "cell_styles":arr(arr(obj({"background":color,"color":color}),8,1),30)},
        "chart":{"chart_type":enum("bar","column","pie"),"title":string(200),"x_label":string(200),"y_label":string(200),
            "legend":boolean,"show_values":boolean,"chart_data":arr(obj({"label":string(120),"value":number(-1e12,1e12,"number"),"color":color},("value",)),30,1)},
        "image":{**media,"link_url":url,"link_target":enum("same_tab","new_tab")},
        "video":media,
        "button":{"text":string(500),"url":url},
        "icon_button":{"text":{"type":"string","minLength":1,"maxLength":500},"url":url,"icon_name":icon},
        "icon":{"icon_name":icon,"icon_label":string(160)},
        "brand_logo":{},
        "divider":{"line_width":number(1,20),"line_color":color,"line_style":enum("single","double","dashed","dotted","fade","wave","wave-tight","zigzag","arc","swoosh")},
        "category":{"category":string(200),"count":number(1,16)},
        "quote":{"text":string(5000),"attribution":string(500)},
        "callout":{"title":string(500),"text":string(5000),"image_url":url,"image_alt":string(500),"card_icon":optional_icon,"card_link_label":string(160),"card_link_url":url},
        "stats":{"items":arr(obj({"value":string(100),"label":string(500),"prefix":string(30),"suffix":string(30),"icon":optional_icon}),8)},
        "faq":{"items":arr(obj({"question":string(500),"answer":string(5000)}),20)},
        "team":{"items":arr(obj({"name":string(200),"title":string(300),"bio":string(1500),"photo":url,"website":url,"twitter":url,"linkedin":url,"email":string(254),"shape":enum("circle","rectangle"),"fit":enum("cover","contain"),"orientation":enum("landscape","portrait"),"zoom":number(1,3,"number"),"focal_x":number(0,100,"number"),"focal_y":number(0,100,"number")}),8)}
    }
    assert set(fields)==BLOCK_TYPES
    defs={}
    for kind,props in fields.items():
        all_props={**common,"type":{"const":kind},**props}
        if kind in APPEARANCE_FIELDS: all_props["appearance"]=obj(appearance[kind])
        required=["type"]
        if kind=="chart": required.append("chart_data")
        if kind=="icon_button": required.append("text")
        defs[kind]=obj(all_props,required)
    defs["block"]={"oneOf":[{"$ref":"#/$defs/"+kind} for kind in sorted(fields)]}
    return {"$schema":"https://json-schema.org/draft/2020-12/schema","title":"FriPeri native block authoring document",
        "description":"Strict authoring subset. Server additionally checks total blocks, nesting, unique anchors, byte size, URL safety, table dimensions and chart semantics; server-normalized output may contain derived fields.",
        **arr({"$ref":"#/$defs/block"},80),"$defs":defs}
