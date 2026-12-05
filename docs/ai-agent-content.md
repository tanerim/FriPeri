# FriPeri AI Agent Guide 01 — Content and Visual Page Builder

<!-- docs-updated: 2026-12-05 -->

> FriPeri agent reference. Prefer the documented REST API, SDK or MCP for autonomous supported tasks. Browser workflows remain available for authorized human operators and unsupported API operations. Live schema and server validation take precedence. Never store credentials in documentation.

Companions: [Design](ai-agent-design.md), [Configuration](ai-agent-configuration.md).

## 1. Start a session
Open /login, enter username and password into the actual form, keep cookies in the browser/session. POST /login accepts username and password; 303 redirects admins to /admin and other roles to /admin/posts. 401 means invalid credentials; 429 means stop and honor Retry-After. Never log secrets or send them to another origin. Inspect the sidebar for available permissions. This section describes browser-only workflows; use the Agent API for supported autonomous tasks. Do not use database or filesystem access as a substitute for the UI. Do not assume username/password imply admin privileges.

## 2. Content navigation
| Task | Admin route | Public route |
|---|---|---|
| Categories | /admin/categories | /category/{slug} |
| Edit category | /admin/categories/{id}/edit | /category/{slug} |
| Posts list | /admin/posts | /posts/{slug} |
| New post | /admin/posts/new | after publication |
| Edit post | /admin/posts/{id}/edit | /posts/{slug} |
| Pages | /admin/pages | /pages/{slug} |
| Edit page | /admin/pages/{id} | /pages/{slug} |
| Homepage | /admin/homepage (Custom Home mode) | / |
| About | /admin/about | follow actual public menu |
| Media Library | /admin/media (admin), shared picker for authorized editors | /static/uploads/{filename} |

Read current state before changes. Identify by ID and slug, not title alone. Avoid duplicates. Save only requested objects. Preserve unrelated language versions, blocks, menu visibility, categories, and metadata.

## 3. Categories
Create via Categories > New category: primary name, descriptions per configured language, optional secondary menu label. Open the category edit page for changes; obtain its actual fields from the live form. Menu visibility/order is managed in Menu. CMS Design (guide 02) controls archive appearance. A category block displays content from a selected category slug, not a category creation operation. Deleting a category requires confirmation and moves associated posts to uncategorized; it does not delete posts. Never delete without explicit authorization.

## 4. Posts
New Content or existing post: Title (required, max 160), Excerpt (max 260), Category, Status (draft/published), Tags (comma-separated), Image/Preview. Language selector switches localized fields and block document. Use Save as Draft for work in progress, Publish only when authorized. Preview first, verify saved state and public slug after publication. A content creator must use an assigned category and may edit only own posts; cannot delete posts. Existing legacy HTML is wrapped as legacy_html without destroying original body fields.
Cover image: Choose image uploads PNG/JPEG/WebP; Media Library opens the same searchable paginated picker used by blocks. Selection reuses existing file without upload. Crop creates an uploaded derivative; Clear selection reverts to saved cover, not deletion. A selected library image is previewable before save; local unsaved upload is not included by the server preview. Do not invent media URLs.

## 5. Pages, Homepage and About
Create a page in /admin/pages with title (max 200); open its editor; slug must be lowercase alphanumeric words separated by hyphens (max 80), unique. Show in menu is independent of publication. Save as Draft stores an unpublished page without publishing; Publish makes it public. For an already published page, draft-save is not available. Homepage supports Content Feed and Custom Home; switching modes affects the public home. About uses the same block editor. Do not change homepage mode or menu visibility unless required. Posts, Pages, About, Custom Home share the same Page Builder and layout library.

## 6. Shared visual editor
Start with a page layout opens the full-page library. Selecting one replaces current blocks after confirmation; undo is possible in the current editing session. Do not replace existing content casually. Blocks adds a single block; Templates inserts an editable Section preset. Drag/reorder in Page Structure; nesting is limited. Select the block in the canvas or tree; Block Inspector exposes Content, Style, Advanced settings. Section anchors and Position & layering are advanced settings. Collapse All / Expand All, Focus Canvas, Inspector modes, undo/redo and Desktop/Tablet/Mobile canvas controls change editing experience. Preview checks actual rendering; canvas is not proof of public appearance.
Templates: Centered CTA, Split CTA, Compact CTA Banner, CTA Card, FriPeri Hero, Feature Cards Hero, Creative Hero, Two Column Text, Two Column Image + Text, Two Column Text + Image, Research Overview, Project Showcase, Resource Library, Personal Profile, Publications, Software Showcase, Image Gallery, Key Metrics, FAQ Section, Contact & CTA, Quote Banner, Latest Updates. Premium page layouts: FriPeri Product, TS Corpus Research, LexiTR Resources, Academic Portfolio, Chromatic Triptych, Color Editorial. Other layouts include One Page Landing, Analytics Dashboard, Research Project, Academic Profile, Event & Workshop, Resources & Knowledge Hub, Publication, Team & Lab, Minimal Portfolio, Services & Solutions. Discover exact current list from gallery. Page layouts do not change global Design. Demo names: FriPeri, TS Corpus, LexiTR, Jane Doe, Joe Doe. Never publish synthetic numbers as facts. No dedicated Testimonials block.

## 7. Block document contract
A document is a JSON array of blocks, at most 80 including nested children, max 500,000 UTF-8 bytes, at most three nested Section levels (depth 0,1,2). Common fields: type, tone (plain/soft/accent/dark/white/custom/page/navigation/secondary), align (left/center/right), width (normal/wide), optional editor_name (100 chars, private), background (#RRGGBB if custom tone), foreground (#RRGGBB), appearance (optional object). Omit unspecified overrides. Unknown appearance keys are dropped; invalid recognized values fail validation. Integers must be integers, not strings or booleans. Preserve unknown existing content by reading current document and using the live schema.

| type | Content fields and constraints |
|---|---|
| section | children array; image optional media URL; svg_url optional generated /static/images/friperi-section-{32 lowercase hex}.svg; anchor unique, starts with letter, then letters/numbers/_/-, max 80 |
| heading | text max 500; level h1/h2/h3; accent max 160 |
| text | html max 20,000; sanitized rich text; use semantic HTML, no scripts/iframes/event handlers |
| list | items strings max 100, each 2000; ordered boolean |
| table | rows max 30, 1–8 columns, equal row lengths, cells strings max 1000; caption max 500; header boolean; optional cell_styles matrix with background/color hex |
| chart | chart_type bar/column/pie; title,x_label,y_label max 200; legend/show_values booleans; chart_data 1–30 rows {label,value,color}; label max 120, finite numeric value abs <= 1e12, pie nonnegative, hex color |
| image | url, alt, caption, link_url, link_target same_tab/new_tab; alt/caption max 500 |
| video | url, alt, caption; supported YouTube/Vimeo or direct MP4/WebM/OGG; no arbitrary iframe |
| button | text max 500, url (relative /path, http(s), # or valid anchor) |
| icon_button | same as button plus icon_name; nonempty accessible text required |
| icon | icon_name, icon_label max 160 |
| brand_logo | built-in FriPeri branding; no external asset required |
| divider | line_width 1–20; line_color hex; line_style single/double/dashed/dotted/fade/wave/wave-tight/zigzag/arc/swoosh |
| category | category slug max 200, count integer 1–16 |
| quote | text max 5000, attribution max 500 |
| callout | title max 500, text max 5000, image_url, image_alt max 500, card_icon, card_link_label max 160, card_link_url |
| stats | items max 8; value max 100, label max 500, prefix/suffix max 30, icon optional |
| team | items max 8; name max 200, title max 300, bio max 1500, photo, website/twitter/linkedin/email; shape circle/rectangle, orientation landscape/portrait, fit cover/contain, zoom 1–3, focal_x/y 0–100 |
| faq | items max 20; question max 500, answer max 5000 |
| legacy_html | html preserved verbatim on save, sanitized on render; use for migration, not new rich content |

URLs max 2048. Media URLs must be HTTPS or valid /static/uploads/filename paths. Links cannot contain credentials, whitespace or backslashes. Team social URLs have host restrictions. Use existing library assets and descriptive alt text. Callout links accept normal safe URLs (not bare anchors). Button and image links can use validated anchors.

## 8. Layout recipes
- Section Background: choose theme tone or select a custom background directly; custom selection switches tone. Set foreground separately. Background image, fit/position, overlay and SVG Designer are separate controls.
- Full-width colored panels: outer Section surface full, layout custom, grid_columns 3, grid_first/second/third 1, grid_align stretch, gap/padding_x/padding_y/radius 0, content_width up to 1920. Each child Section has its own background/foreground, height and padding. Mobile layout stack and mobile gap 0. Use nested Sections to stack buttons beside another column.
- Hero: height_mode viewport, surface full, custom grid or split, one h1, concise text and CTA. Use top/bottom shape dividers and matching neighboring backgrounds; preview clipping and overlap.
- Editorial headings: independent accent, family, line height, letter spacing, max width. Use restrained typography and valid contrast.
- Cards: Callout styles classic/minimal/outline/filled/soft; optional icon, image, link. Statistics classic/minimal/band/cards/editorial. Image composition offset/overlap, backplate and silhouette. Test mobile reset.
- Responsive: tablet overrides 641–1024 px, mobile <=640 px; auto/unset retains normal behavior. Hidden sections stay editable. Desktop defaults apply otherwise. Check actual viewport and nested grids.
- CTA: configure both normal background/text and hover background/text together. Contrast target 4.5:1 for regular text; avoid arbitrary dark-on-dark combinations.
- Use zero gap for color-block layouts, adequate internal padding for text. Avoid overusing decorative effects.

Example valid document (illustrative):
```json
[{"type":"section","tone":"custom","background":"#182b2b","foreground":"#ffffff","width":"wide","align":"left","anchor":"welcome","appearance":{"surface":"full","layout":"custom","grid_columns":2,"grid_first":65,"grid_second":35,"gap":0,"padding_x":0,"padding_y":0,"radius":0,"mobile_layout":"stack","mobile_gap":0,"mobile_padding_x":0,"mobile_padding_y":0},"children":[{"type":"section","tone":"custom","background":"#182b2b","foreground":"#ffffff","appearance":{"padding_x":32,"padding_y":48},"children":[{"type":"heading","level":"h1","text":"FriPeri","appearance":{"font_size":64,"font_weight":"heavy"}},{"type":"text","html":"<p>Build your next idea.</p>"},{"type":"button","text":"Contact","url":"/contact","appearance":{"variant":"solid","button_background":"#ffffff","button_text":"#182b2b","button_hover":"#d9ed75","button_hover_text":"#182b2b","hover_effect":"color"}}]},{"type":"section","tone":"custom","background":"#d9ed75","foreground":"#182b2b","appearance":{"padding_x":24,"padding_y":48},"children":[{"type":"heading","level":"h2","text":"Create."}]}]}]
```

## 9. Exact appearance allowlist (backend source)
The following Python mapping is copied from custom_home.py, not executable instructions for the agent. Tuple of integers = inclusive range; tuple of strings = choices; 'color' = six-digit hex. Use this reference for serialized documents, not guessed CSS properties. UI options may differ from persisted values; verify round-trip.
```python
APPEARANCE_FIELDS = {
    'section': {**{f'{device}_{key}': rule for device in ('tablet', 'mobile') for key, rule in {
                    'layout': ('auto', 'stack', 'two', 'three', 'actions'),
                    'padding_x': (0, 120), 'padding_y': (0, 200), 'gap': (0, 100),
                    'min_height': (0, 1200), 'align': ('auto', 'left', 'center', 'right'),
                    'visibility': ('show', 'hide')}.items()},
                'layout': ('stack', 'two', 'split', 'reverse_split', 'three', 'six', 'actions', 'custom'),
                'grid_columns': (2, 3), 'grid_first': (1, 100), 'grid_second': (1, 100), 'grid_third': (1, 100),
                'grid_align': ('stretch', 'start', 'center', 'end'),
                'layer_mode': ('normal', 'overlap'), 'layer_overlap': (0, 160),
                'layer_x': (-80, 80), 'layer_y': (-80, 80), 'layer_order': ('back', 'normal', 'front'),
                'surface_opacity': (0, 100), 'layer_mobile': ('reset', 'keep'),
                'surface': ('standard', 'full'), 'vertical_align': ('start', 'center', 'end'),
                 'height_mode': ('auto', 'viewport', 'custom'),
                'content_width': (360, 1920), 'min_height': (0, 1200), 'padding_y': (0, 200),
                'padding_x': (0, 120), 'gap': (0, 100), 'radius': (0, 120),
                'background_fit': ('cover', 'contain'), 'background_position': ('center', 'left', 'right', 'top', 'bottom'),
                'overlay_color': 'color', 'overlay_opacity': (0, 100),
                'svg_pattern': ('none', 'ribbons', 'waves', 'grid', 'dots', 'orbits', 'topography', 'diagonals', 'mesh'),
                'svg_primary': 'color', 'svg_secondary': 'color', 'svg_opacity': (0, 100),
                'svg_tertiary': 'color', 'svg_quaternary': 'color',
                      'svg_colors': (2, 4), 'svg_placement': ('full', 'left', 'right', 'center', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right'),
                      'svg_rotation': (-180, 180), 'svg_scale': (25, 220),
                      'svg_frequency': (1, 12), 'svg_amplitude': (5, 120),
                      'svg_density': (2, 24), 'svg_stroke': (1, 12), 'edge': ('flat', 'wave'), 'edge_color': 'color',
                'landing_style': ('none', 'hero', 'intro', 'features', 'showcase', 'steps', 'contrast', 'closing'),
                **{f'edge_{side}_shape': ('none', 'wave', 'double_wave', 'diagonal', 'reverse_diagonal', 'curve', 'triangle') for side in ('top', 'bottom')},
                **{f'edge_{side}_height': (12, 180) for side in ('top', 'bottom')},
                **{f'edge_{side}_opacity': (0, 100) for side in ('top', 'bottom')},
                **{f'edge_{side}_{key}': 'color' for side in ('top', 'bottom') for key in ('color', 'secondary')},
                **{f'edge_{side}_flip': ('no', 'yes') for side in ('top', 'bottom')}},
    'heading': {'font_size': (18, 160), 'font_weight': ('normal', 'bold', 'heavy'),
                'font_family': ('inherit', 'sans', 'serif', 'monospace'),
                'font_style': ('normal', 'italic'), 'line_height': (90, 220),
                'letter_spacing': (-8, 20), 'text_transform': ('none', 'uppercase', 'lowercase', 'capitalize'),
                'max_width': (200, 1600),
                'accent_color': 'color', 'accent_opacity': (0, 100), 'accent_style': ('color_only', 'underline'), 'accent_new_line': ('yes', 'no'),
                'accent_font_size': (18, 160), 'accent_font_weight': ('normal', 'medium', 'semibold', 'bold', 'heavy'),
                'accent_font_style': ('normal', 'italic'), 'accent_font_family': ('sans', 'serif', 'monospace')},
    'list': {'font_size': (10, 72), 'item_gap': (0, 48),
             'font_family': ('sans', 'serif', 'monospace'),
             'font_weight': ('normal', 'medium', 'semibold', 'bold', 'heavy'),
             'font_style': ('normal', 'italic')},
    'table': dict.fromkeys(('cell_background', 'cell_color', 'header_background', 'header_color'), 'color'),
    'button': {'button_background': 'color', 'button_hover': 'color', 'button_text': 'color',
               'button_hover_text': 'color', 'font_size': (10, 48), 'font_weight': ('normal', 'italic', 'medium', 'semibold', 'semibold_italic', 'bold', 'heavy'), 'width_mode': ('auto', 'full', 'custom'),
               'width_px': (40, 1200), 'height': (24, 240), 'radius': (0, 120),
               'variant': ('plain', 'solid', 'outline', 'ghost', 'text_link', 'underlined'),
               'icon': ('external','arrow','none','arrow-up-light','arrow-up-heavy',
                        'arrow-down-light','arrow-down-heavy','arrow-left-light','arrow-left-heavy',
                        'arrow-right-light','arrow-right-heavy'),
               'hover_effect': ('none','color','lift'), 'border_width': (0, 8),
               'border_color': 'color', 'padding_x': (0, 96), 'padding_y': (0, 48),
               'target': ('same_tab', 'new_tab')},
    'icon_button': {'button_background': 'color', 'button_hover': 'color',
                    'button_text': 'color', 'button_hover_text': 'color',
                    'font_size': (10, 48), 'width_mode': ('auto', 'full', 'custom'),
                    'width_px': (40, 1200), 'height': (24, 240), 'radius': (0, 120),
                    'variant': ('solid', 'outline', 'ghost', 'text_link', 'underlined'),
                    'border_width': (0, 8), 'border_color': 'color',
                    'padding_x': (0, 96), 'padding_y': (0, 48),
                    'target': ('same_tab', 'new_tab')},
    'divider': {'padding_top': (0, 240), 'padding_bottom': (0, 240)},
    'icon': {'icon_size': (12, 160), 'icon_color': 'color',
             'background_mode': ('none', 'circle', 'rounded', 'square'),
             'frame_size': (24, 220), 'frame_color': 'color',
             'radius': (0, 80), 'shadow': ('none', 'soft', 'medium')},
    'image': {
        'composition': ('normal', 'offset', 'overlap'),
        'image_offset_x': (-160, 160), 'image_offset_y': (-160, 160),
        'image_rotation': (-20, 20), 'image_layer': ('back', 'normal', 'front'),
        'image_mobile': ('reset', 'keep'), 'backplate': ('none', 'solid', 'outline', 'dots'),
        'backplate_color': 'color', 'backplate_x': (-60, 60), 'backplate_y': (-60, 60),
        'backplate_radius': (0, 120), 'backplate_border': (1, 12),
        'image_shape': ('default', 'circle', 'arch', 'asymmetric'),
        'fit': ('cover', 'contain', 'fill', 'scale-down'),
        'ratio': ('original', 'square', 'four_three', 'three_two', 'wide', 'portrait', 'cinema'),
        'position': ('center', 'top', 'bottom', 'left', 'right',
                     'top_left', 'top_right', 'bottom_left', 'bottom_right'),
        'width_mode': ('auto', 'full', 'custom', 'percent'),
        'width_percent': (1, 100),
        'width_px': (100, 1920),
        'height_px': (0, 1200),
        'radius': (0, 120),
        'border_width': (0, 16),
        'border_color': 'color',
        'frame_background': 'color',
        'padding': (0, 80),
        'shadow': ('none', 'soft', 'medium', 'strong'),
        'hover': ('none', 'zoom', 'lift'),
        'image_action': ('auto', 'none', 'link', 'lightbox'),
        'caption_align': ('left', 'center', 'right'),
        'caption_size': (10, 32),
        'loading': ('lazy', 'eager'),
        'decoding': ('async', 'auto', 'sync'),
        'fetch_priority': ('auto', 'high', 'low'),
    },
    'callout': {
        'card_style': ('classic', 'minimal', 'outline', 'filled', 'soft'),
        'card_align': ('inherit', 'left', 'center', 'right'), 'card_min_height': (0, 800),
        'card_hover': ('none', 'lift'), 'icon_color': 'color', 'icon_size': (12, 100),
        'icon_background': 'color', 'icon_frame': ('none', 'circle', 'rounded'), 'link_color': 'color',
        'accent_side': ('left', 'right', 'top', 'bottom', 'none'),
        'accent_type': ('line', 'double', 'gradient'),
        'accent_color': 'color', 'accent_width': (0, 24),
        'shadow': ('none', 'soft', 'medium', 'strong'),
        'background_color': 'color', 'border_color': 'color',
        'border_width': (0, 10), 'radius': (0, 80),
        'padding': (8, 96),
        'title_color': 'color', 'body_color': 'color',
        'title_size': (14, 90), 'body_size': (10, 48),
        'title_weight': ('normal', 'medium', 'semibold', 'bold', 'heavy'),
        'body_weight': ('normal', 'medium', 'semibold', 'bold'),
        'title_style': ('normal', 'italic'),
        'body_style': ('normal', 'italic'),
        'title_decoration': ('none', 'underline'),
        'body_decoration': ('none', 'underline'),
        'image_position': ('none', 'left', 'right', 'top', 'bottom'),
        'image_width': (15, 65), 'image_fit': ('cover', 'contain'),
        'image_ratio': ('original', 'square', 'four_three', 'wide', 'portrait'),
        'image_radius': (0, 60),
        'gap': (0, 80),
    },
    'team': {
        'direction': ('vertical', 'horizontal'),
        'style': ('classic', 'cards', 'alternating', 'checkerboard'),
        'columns': (1, 4), 'photo_width': (72, 360),
        'gap': (8, 80), 'card_padding': (0, 64),
        'radius': (0, 60), 'accent_color': 'color',
        'card_background': 'color',
        'shadow': ('none', 'soft', 'medium'),
        'title_size': (11, 36), 'title_color': 'color',
        'title_weight': ('normal', 'medium', 'semibold', 'bold', 'heavy'),
        'title_style': ('normal', 'italic'),
        'title_font': ('inherit', 'sans', 'serif', 'monospace'),
    },
    'quote': {'font_size': (12, 72), 'attribution_size': (10, 36), 'quote_color': 'color',
              'attribution_color': 'color', 'border_color': 'color', 'border_width': (0, 12),
              'font_style': ('normal', 'italic')},
    'stats': {'count_up': ('yes', 'no'), 'value_color': 'color', 'label_color': 'color', 'card_background': 'color',
              'value_size': (16, 120), 'label_size': (10, 48), 'columns': (1, 4),
              'gap': (0, 64), 'padding': (0, 64),
              'stats_style': ('classic', 'minimal', 'band', 'cards', 'editorial'),
              'stats_align': ('inherit', 'left', 'center', 'right'),
              'value_weight': ('normal', 'medium', 'semibold', 'bold', 'heavy'),
              'label_weight': ('normal', 'medium', 'semibold', 'bold'),
              'value_family': ('inherit', 'sans', 'serif', 'monospace'),
              'label_family': ('inherit', 'sans', 'serif', 'monospace'),
              'stats_divider': ('none', 'line'), 'divider_color': 'color',
              'border_width': (0, 8), 'border_color': 'color', 'radius': (0, 80),
              'shadow': ('none', 'soft', 'medium'), 'icon_color': 'color', 'icon_size': (12, 80),
              'mobile_columns': ('one', 'two')},
}

```

### Icon allowlist
```python
ICON_BUTTON_NAMES = (
    'house', 'arrow-right', 'arrow-left', 'arrow-up-right', 'envelope',
    'telephone', 'search', 'download', 'share', 'link-45deg', 'github',
    'linkedin', 'instagram', 'youtube', 'heart', 'star', 'plus-lg',
    'chevron-right', 'geo-alt', 'calendar', 'file-earmark-text', 'book',
    'chat-dots', 'globe', 'people', 'graph-up', 'gear', 'play-fill',
    'camera', 'image', 'info-circle', 'question-circle',
    'arrow-down', 'arrow-down-circle-fill', 'arrow-up', 'arrow-up-circle-fill', 'arrow-left-circle-fill', 'arrow-right-circle-fill', 'arrow-left-short', 'arrow-right-short', 'arrow-up-short', 'arrow-down-short', 'chevron-up', 'chevron-down', 'chevron-left', 'chevron-double-left', 'chevron-double-right', 'chevron-double-up', 'chevron-double-down', 'arrow-up-left', 'arrow-down-left', 'arrow-down-right', 'box-arrow-up-right', 'check-lg', 'check-circle', 'x-lg', 'plus-circle', 'minus-circle', 'lightning-charge', 'bar-chart', 'bar-chart-line', 'pie-chart', 'diagram-3', 'share-fill', 'cloud-download', 'person', 'person-circle', 'shield-check', 'mortarboard', 'journal-text', 'chat-square-text', 'database', 'code-slash', 'layers', 'palette', 'brush', 'flower1', 'sun', 'moon', 'compass', 'pin-map', 'paperclip', 'clock', 'bell', 'flag', 'eye', 'lock', 'unlock',
)
```

## 10. Advanced authenticated form integration
Prefer UI. If using an HTTP client, GET the real editor first and parse script#builder-config (page, endpoint, documents, languages, token, languageCode, design, categories). Do not fabricate tokens. Use the same authenticated cookie session and multipart form fields. Read all metadata and all language documents before mutation. Each language document is serialized JSON using prefixes post_, page_, about_page_, custom_home_ plus language suffix (usually en/secondary; use actual config). Send editor_token, content_language_code and homepage_mode=custom where applicable. Posts additionally submit creation_key for new editor sessions, title/excerpt per language, category_id, tags, status, optional image file or cover_media_url. A new post creation_key is generated by the editor; reuse for retries to prevent duplicates. Pages submit title, slug, show_in_menu=1 if checked. Send save_action=draft for an unpublished draft, or save_action=publish only when authorized; omission retains legacy publish behavior. Preview endpoint is endpoint + /preview?lang={actual language code}, with document=current language JSON and current post metadata if applicable. Use existing upload UI; picker GET /admin/media/picker?q=...&page=... returns images, count, page, pages. Cover media URL must identify an existing regular allowed image, not a symlink or arbitrary URL. Do not assume these internal form routes are stable public APIs. For 400 fix validation; 403 stop/re-authenticate only if session expired; 409 reload language/document state and reconcile; 404 recheck target; 429 stop. Never retry writes blindly after lost responses; re-read first.

## 11. Completion checks
Reopen the editor; confirm persisted metadata, blocks, language versions, cover and target slug. Preview desktop/tablet/mobile; check headings, spacing, button normal/hover/focus contrast, images, links, anchors and overflow. On publication check public URL. Report actual changes, object IDs, status, verification results and limitations. Do not claim a browser test if only code or form validation was performed.

Sources: custom_home.py; main.py; static/home-builder.js; static/editor.js; static/custom-home.css; static/page-builder-refresh.css; templates/admin/custom_home.html, post_form.html, page.html, homepage.html, about.html; templates/partials/content_blocks.html; media_library.py.

## 12. Agent API v1 and MCP

The dedicated API is available under /api/agent/v1 after deploying the new application and running its normal database migration. Browser username/password authentication remains unchanged. Programmatic agents require a separate scoped bearer credential issued through Configuration → AI Agents or by a trusted local server operator; do not send a CMS password to this API.

On the server, from the project environment, with the actual configured database path:
```bash
python agent_tokens.py --db db/site.db issue agent_username --scopes read validate content:write --ttl 86400
python agent_tokens.py --db db/site.db list
python agent_tokens.py --db db/site.db revoke TOKEN_ID
```
The bearer secret is shown once. Store securely and supply via Authorization: Bearer TOKEN. Add content:publish only if the task permits publication or modification of already-published content. Audit access requires admin and audit:read. Tokens expire, are revocable, are bound to a user and its session epoch, and have effective scopes intersected with current role.

| Method | Endpoint suffix | Scope |
|---|---|---|
| GET | /schema | read |
| GET | /context | read |
| GET | /documents/post or /documents/page?offset=0 | read |
| GET | /documents/{kind}/{id}?language=en | read |
| POST | /validate | validate |
| POST | /documents/{kind}/{id}?language=en | content:write; content:publish additionally for published target |
| GET | /audit?offset=0 | audit:read |

Validate accepts {"document":[...]}; returns normalized document, revision and persisted=false. Read document first; use its revision, actual language code and replacement blocks. POST replacement accepts {"revision":"...","document":[...],"dry_run":true}. Review normalized result before explicitly setting dry_run=false. Re-read after mutation. A 409 means stale revision: merge rather than blindly retry. Status remains unchanged; this endpoint does not create, delete or publish a draft. Audit entries record successful mutations with token/user IDs, target, timestamp and before/after revisions, not content or secrets. Dry-runs do not change documents or append mutation records. A validation result does not certify visual layout or links.

MCP stdio bridge: run python /absolute/path/friperi_mcp.py with FRIPERI_URL (HTTPS origin only) and FRIPERI_TOKEN injected via the MCP client's secret environment. The bridge exposes capabilities, recursive schema, context, list/read/validate/replace document, create page, page state, preview and audit tools. It does not use browser cookies. It refuses redirects. Example client configuration (adapt secret injection to your client):
```json
{"mcpServers":{"friperi":{"command":"python","args":["/absolute/path/friperi_mcp.py"],"env":{"FRIPERI_URL":"https://your-site.example","FRIPERI_TOKEN":"<secret supplied securely>"}}}}
```
Current scope: standalone draft page creation, existing post/page block documents, standalone page preview and explicitly authorized standalone publication through REST. Category mutations, post creation, metadata changes, global design, configuration, media upload and deletion are not Agent API operations. GET /schema/document returns the recursive authoring JSON Schema; GET /schema returns capabilities and appearance constraints. The SDK and MCP bridge do not expose publication methods. See the on-site [Agent index](ai-agent-index.md) for the current endpoint workflow.

## Agent page workflow (preferred over browser form discovery)
Use a short-lived bearer token with read, validate, content:write. Do NOT grant content:publish for tasks requiring human approval. Base path remains /api/agent/v1. Use JSON request bodies and Authorization: Bearer <token>. Never print the token. No browser login or editor_token is needed for this API.

1. GET /context and /schema to discover languages and appearance settings.
2. POST /pages with {"title":"AI Agent Test - LexiTR","slug":"ai-agent-test-lexitr"}. Returns id and published:false. On 409 SLUG_EXISTS inspect the returned existing page; never create a suffixed duplicate or overwrite without authorization. On network failure check the page list before retrying creation.
3. GET /documents/page/{id}?language=en for the document revision.
4. POST /validate with {"document":[...]} using a real JSON array. Invalid documents return a validation message.
5. POST /pages/{id}/preview?language=en with {"document":[...]} returns HTML without persistence. Save locally and inspect.
6. POST /documents/page/{id}?language=en with {"revision":"<revision from step 3>","document":[...],"dry_run":true}. If valid, repeat with dry_run:false and the same original revision to persist the unpublished draft. Verify by GET. Never replace an unrelated page.
7. Stop at draft unless the user explicitly authorized publication. Publication is a separate privileged operation: GET /pages/{id} for the whole-page revision, then POST /pages/{id}/publish with {"revision":"<whole-page revision>","confirm":true}. This requires content:publish. Do not perform this operation without explicit approval. A draft-only token cannot publish.

Browser fallback: POST /admin/pages accepts editor_token and title as form fields. Read the 303 Location RESPONSE HEADER, never the body. For preview send editor_token and document to /admin/pages/{id}/preview?lang=en. For save send editor_token, title, slug, page_en and all other configured page_<suffix> documents, show_in_menu (0/1), content_language_code if applicable, and save_action=draft or publish. The field token is incorrect. A 403 INVALID_EDITOR_TOKEN is not session expiry; do not repeatedly log in. Never repeat a successful POST to recover a missing response header.

## Agent integration guides
For programmatic integration, see [Python SDK](ai-agent-sdk.md) and [Generic MCP Integration](ai-agent-mcp.md). Prefer scoped bearer tokens over browser credentials for autonomous draft workflows.

## Agent Design Quality Checklist

- Heading text and accent are separate, concatenated phrases, not a search-and-highlight operation. For example, use text="A research workspace for" and accent="Turkish." Do not repeat "Turkish" in text. Omit accent if no separate phrase is needed.
- Start with default letter spacing; avoid negative overrides unless the rendered heading has been inspected. Keep cards readable with adequate inner padding, consistent widths and contrast.
- Use actual supported responsive layouts, and verify normal/hover button colors, destinations and anchors. A valid JSON document does not prove visual quality. Use native grouping for side-by-side actions where supported.
- Label synthetic figures visibly. Do not invent attributed quotations, team members, affiliations, dataset sizes or testimonials. Avoid unsupported claims about the featured resource.
- Compare the normalized response to the intended layout and check the saved document. Report any untested viewport or unavailable decorative asset.
