"""Validated, language-aware page blocks for the visual homepage builder."""
import html
import json
import math
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit, parse_qs

MAX_DOCUMENT_BYTES = 500_000
SECTION_SVG_FILENAME = r'friperi-section-[0-9a-f]{32}\.svg'
SECTION_SVG_FIELDS = {'svg_pattern': ('ribbons', 'waves', 'grid', 'dots', 'orbits', 'topography', 'diagonals', 'mesh'),
                      'svg_primary': 'color', 'svg_secondary': 'color', 'svg_opacity': (0, 100),
                      'svg_tertiary': 'color', 'svg_quaternary': 'color',
                      'svg_colors': (2, 4), 'svg_placement': ('full', 'left', 'right', 'center', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right'),
                      'svg_rotation': (-180, 180), 'svg_scale': (25, 220),
                      'svg_frequency': (1, 12), 'svg_amplitude': (5, 120),
                      'svg_density': (2, 24), 'svg_stroke': (1, 12)}
# Bootstrap Icons (MIT); allowlisted icon names are safe in CSS classes.
ICON_BUTTON_NAMES = (
    'house', 'arrow-right', 'arrow-left', 'arrow-up-right', 'envelope',
    'telephone', 'search', 'download', 'share', 'link-45deg', 'github',
    'linkedin', 'instagram', 'youtube', 'heart', 'star', 'plus-lg',
    'chevron-right', 'geo-alt', 'calendar', 'file-earmark-text', 'book',
    'chat-dots', 'globe', 'people', 'graph-up', 'gear', 'play-fill',
    'camera', 'image', 'info-circle', 'question-circle',
    'arrow-down', 'arrow-down-circle-fill', 'arrow-up', 'arrow-up-circle-fill', 'arrow-left-circle-fill', 'arrow-right-circle-fill', 'arrow-left-short', 'arrow-right-short', 'arrow-up-short', 'arrow-down-short', 'chevron-up', 'chevron-down', 'chevron-left', 'chevron-double-left', 'chevron-double-right', 'chevron-double-up', 'chevron-double-down', 'arrow-up-left', 'arrow-down-left', 'arrow-down-right', 'box-arrow-up-right', 'check-lg', 'check-circle', 'x-lg', 'plus-circle', 'minus-circle', 'lightning-charge', 'bar-chart', 'bar-chart-line', 'pie-chart', 'diagram-3', 'share-fill', 'cloud-download', 'person', 'person-circle', 'shield-check', 'mortarboard', 'journal-text', 'chat-square-text', 'database', 'code-slash', 'layers', 'palette', 'brush', 'flower1', 'sun', 'moon', 'compass', 'pin-map', 'paperclip', 'clock', 'bell', 'flag', 'eye', 'lock', 'unlock',
)

BLOCK_TYPES = {'section', 'heading', 'text', 'list', 'table', 'chart', 'image', 'video', 'button', 'icon_button', 'icon', 'brand_logo', 'divider', 'category', 'quote', 'callout', 'stats', 'team', 'faq', 'legacy_html'}

# Optional presentation settings keep existing documents on their theme defaults.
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


def validate_appearance(value, fields):
    if not isinstance(value, dict):
        raise ValueError('Invalid appearance settings')
    result = {}
    for key, rule in fields.items():
        if key not in value:
            continue
        setting = value[key]
        if rule == 'color':
            valid = isinstance(setting, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', setting)
            if valid:
                setting = setting.lower()
        elif isinstance(rule[0], int):
            valid = type(setting) is int and rule[0] <= setting <= rule[1]
        else:
            valid = isinstance(setting, str) and setting in rule
        if not valid:
            raise ValueError(f'Invalid appearance setting: {key}')
        result[key] = setting
    return result


def starter_document(settings, suffix='en'):
    """Editable initial homepage, populated only during first installation."""
    def value(key):
        return settings.get(f'{key}_{suffix}') or settings.get(f'{key}_en', '')

    style = {'tone': 'plain', 'align': 'center', 'width': 'normal'}
    blocks = [
        {**style, 'type': 'heading', 'level': 'h3', 'text': value('hero_kicker')},
        {**style, 'type': 'heading', 'level': 'h1', 'text': value('hero_title') or settings['site_name']},
        {**style, 'type': 'text', 'html': html.escape(value('hero_copy'), quote=False)},
    ]
    # Setup permits longer text than builder headings; keep it without truncation.
    for index, block in enumerate(blocks[:2]):
        if len(block['text']) > 500:
            blocks[index] = {**style, 'type': 'text', 'html': html.escape(block['text'], quote=False)}
    if settings.get('show_contact_link', '1') == '1':
        blocks.append({**style, 'type': 'button', 'text': 'Get in touch', 'url': '/contact'})
    for category in ('blog', 'notlar'):
        blocks.append({**style, 'type': 'category', 'category': category, 'count': 4, 'width': 'wide'})
    return json.dumps(validate_document(json.dumps(blocks)), ensure_ascii=False)


def safe_url(value, media=False):
    if not isinstance(value, str) or len(value) > 2048:
        return ''
    value = value.strip()
    if re.search(r'[\s\x00-\x1f\x7f\\]', value):
        return ''
    if value.startswith('/') and not value.startswith('//'):
        return value if not media or re.fullmatch(r'/static/uploads/[A-Za-z0-9_.-]+', value) else ''
    try:
        parsed = urlsplit(value)
        if parsed.scheme in ({'https'} if media else {'http', 'https'}) and parsed.hostname and not parsed.username and not parsed.password:
            _ = parsed.port
            return value
    except ValueError:
        pass
    return ''


def video_source(value):
    """Return a file URL or a canonical embed URL; never accept arbitrary iframes."""
    value = safe_url(value, media=True)
    if not value:
        return None
    parsed = urlsplit(value)
    host = parsed.hostname
    identifier = ''
    if host in {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'}:
        if parsed.path == '/watch':
            identifier = parse_qs(parsed.query).get('v', [''])[0]
        elif parsed.path.startswith(('/embed/', '/shorts/')):
            identifier = parsed.path.split('/')[2]
    elif host == 'youtu.be':
        identifier = parsed.path.strip('/')
    if re.fullmatch(r'[A-Za-z0-9_-]{11}', identifier):
        return {'kind': 'embed', 'url': f'https://www.youtube-nocookie.com/embed/{identifier}'}
    if host in {'vimeo.com', 'www.vimeo.com', 'player.vimeo.com'}:
        identifier = parsed.path.rstrip('/').split('/')[-1]
        if re.fullmatch(r'[0-9]{1,12}', identifier):
            return {'kind': 'embed', 'url': f'https://player.vimeo.com/video/{identifier}'}
    if parsed.path.lower().endswith(('.mp4', '.webm', '.ogg')):
        return {'kind': 'file', 'url': value}
    return None


def safe_text_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        return ''
    if re.search(r'[\s\x00-\x1f\x7f\\]', value):
        return ''
    if re.fullmatch(r'#[A-Za-z][\w:.-]*|mailto:[^\s<>"\\]+|tel:[+0-9().-]+', value):
        return value
    return safe_url(value)


class InlineHTML(HTMLParser):
    allowed = {'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins',
               'sub', 'sup', 'mark', 'small', 'span', 'a', 'br', 'p', 'div', 'img',
               'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code',
               'kbd', 'samp', 'var', 'abbr', 'cite', 'q', 'hr', 'ul', 'ol', 'li',
               'dl', 'dt', 'dd', 'table', 'caption', 'thead', 'tbody', 'tfoot',
               'tr', 'th', 'td', 'figure', 'figcaption', 'details', 'summary'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.stack = []
        self.suppressed = 0

    def handle_starttag(self, tag, attrs):
        if tag in {'script', 'style', 'iframe', 'object', 'svg', 'math'}:
            self.suppressed += 1
        if self.suppressed or tag not in self.allowed:
            return
        attributes = ''
        values = dict(attrs)
        # Only bounded presentation values, never arbitrary CSS or event handlers.
        styles = []
        for declaration in (values.get('style') or '').split(';'):
            key, sep, value = declaration.partition(':')
            key, value = key.strip().lower(), value.strip().lower()
            if not sep:
                continue
            valid = {
                'text-align': r'left|center|right|justify',
                'color': r'#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)',
                'background-color': r'#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)',
                'font-size': r'(?:[8-9]|[1-6][0-9]|7[0-2])px|smaller|larger',
                'vertical-align': r'sub|super|baseline',
                'font-weight': r'normal|bold|[1-9]00',
                'font-style': r'normal|italic',
                'text-decoration': r'none|underline|line-through',
                'font-family': r'serif|sans-serif|monospace',
                'line-height': r'1|1\.5|2|2\.5|3',
                'margin-left': r'(?:40|80|120)px',
            }.get(key)
            if valid and re.fullmatch(valid, value):
                styles.append(f'{key}:{value}')
        if styles:
            attributes += f' style="{";".join(styles)}"'
        for key in ('title', 'id'):
            if values.get(key):
                attributes += f' {key}="{html.escape(values[key][:500], quote=True)}"'
        if values.get('dir') in {'ltr', 'rtl', 'auto'}:
            attributes += f' dir="{values["dir"]}"'
        for key in ({'colspan', 'rowspan'} if tag in {'td', 'th'} else {'start', 'value'} if tag in {'ol', 'li'} else set()):
            if re.fullmatch(r'[0-9]{1,3}', values.get(key) or ''):
                attributes += f' {key}="{values[key]}"'
        if tag == 'th' and values.get('scope') in {'row', 'col'}:
            attributes += f' scope="{values["scope"]}"'
        if tag == 'details' and 'open' in values:
            attributes += ' open'
        if tag == 'img':
            values = dict(attrs)
            orig_class = (values.get('class') or '').split()
            align = next((value for value in ('left', 'right', 'none') if f'rich-image-{value}' in orig_class), 'none')
            width = next((value for value in ('25', '40', '50', '100') if f'rich-image-width-{value}' in orig_class), '40')
            src = safe_url(values.get('src', ''), media=True)
            if not src:
                return
            alt = html.escape((values.get('alt') or '')[:500], quote=True)
            loading = 'eager' if values.get('data-rich-loading') == 'eager' else 'lazy'
            attributes = (f' src="{html.escape(src, quote=True)}" alt="{alt}"'
                          f' class="rich-image rich-image-{align} rich-image-width-{width}"'
                          f' loading="{loading}"')
            options = {
                'ratio': ('original','square','four_three','three_two','wide','portrait','cinema'),
                'fit': ('cover','contain','fill','scale-down'),
                'position': ('center','top','bottom','left','right','top_left','top_right','bottom_left','bottom_right'),
                'shadow': ('none','soft','medium','strong'),
                'hover': ('none','zoom','lift'),
                'action': ('none','lightbox','link'),
                'loading': ('lazy','eager'),
                'caption-align': ('left','center','right'),
            }
            limits = {
                'radius': (0,120), 'border': (0,16), 'padding': (0,80),
                'custom-width': (0,1920), 'height': (0,1200),
            }
            for key, allowed in options.items():
                value = values.get('data-rich-' + key)
                if value in allowed:
                    attributes += f' data-rich-{key}="{value}"'
            for key, (low,high) in limits.items():
                value = values.get('data-rich-' + key, '') or ''
                if re.fullmatch(r'[0-9]{1,4}', value) and low <= int(value) <= high:
                    attributes += f' data-rich-{key}="{value}"'
            for key in ('border-color','frame-color'):
                value = values.get('data-rich-' + key, '') or ''
                if re.fullmatch(r'#[a-fA-F0-9]{6}', value):
                    attributes += f' data-rich-{key}="{value}"'
            link = values.get('data-rich-link', '')
            if link and link.startswith('https://') and safe_url(link):
                attributes += f' data-rich-link="{html.escape(link,quote=True)}"'
            caption = (values.get('data-rich-caption') or '')[:500]
            if caption:
                attributes += f' data-rich-caption="{html.escape(caption,quote=True)}"'
        if tag == 'a':
            href = safe_text_url(values.get('href', ''))
            if href:
                attributes += f' href="{html.escape(href, quote=True)}" rel="noopener noreferrer"'
                if values.get('target') == '_blank':
                    attributes += ' target="_blank"'
        self.parts.append(f'<{tag}{attributes}>')
        if tag not in {'br', 'img', 'hr'}:
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in {'br', 'img', 'hr'}:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag in {'script', 'style', 'iframe', 'object', 'svg', 'math'}:
            self.suppressed = max(0, self.suppressed - 1)
            return
        if self.suppressed or tag not in self.stack:
            return
        while self.stack:
            current = self.stack.pop()
            self.parts.append(f'</{current}>')
            if current == tag:
                break

    def handle_data(self, data):
        if not self.suppressed:
            self.parts.append(html.escape(data))


def clean_inline(value):
    parser = InlineHTML()
    parser.feed(value)
    parser.close()
    return ''.join(parser.parts) + ''.join(f'</{tag}>' for tag in reversed(parser.stack))


def text(value, limit=20_000):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError('Invalid text')
    value.encode('utf-8')
    return value



def divider_wave_path(style):
    """Smooth, bounded decorative SVG paths. Shared geometry with the editor."""
    if style == 'wave':
        return 'M0 24 C150 5 250 5 400 24 S650 43 800 24 S1050 5 1200 24'
    if style == 'wave-tight':
        return 'M0 24 C65 14 135 14 200 24 S335 34 400 24 S535 14 600 24 S735 34 800 24 S935 14 1000 24 S1135 34 1200 24'
    if style == 'zigzag':
        return 'M0 24 ' + ' '.join(f'L{x + 25} 18 L{x + 50} 30' for x in range(0, 1200, 50))
    if style == 'arc':
        return 'M0 32 Q600 -16 1200 32'
    if style == 'swoosh':
        return 'M0 39 C330 38 460 3 690 17 S1020 38 1200 6'
    return ''

def validate_document(raw):
    if not isinstance(raw, str) or len(raw.encode('utf-8')) > MAX_DOCUMENT_BYTES:
        raise ValueError('Page is too large')
    try:
        data = json.loads(raw or '[]')
    except (ValueError, RecursionError) as exc:
        raise ValueError('Invalid page data') from exc
    return _validate_blocks(data, 0, [80], set())


def _validate_blocks(data, depth, remaining, anchors):
    if not isinstance(data, list) or len(data) > remaining[0]:
        raise ValueError('Use at most 80 blocks')
    remaining[0] -= len(data)
    result = []
    for item in data:
        if not isinstance(item, dict) or not isinstance(item.get('type'), str) or item.get('type') not in BLOCK_TYPES:
            raise ValueError('Invalid block')
        kind = item['type']
        block = {'type': kind,
                 'tone': item.get('tone') if item.get('tone') in ('plain', 'soft', 'accent', 'dark', 'white', 'custom', 'page', 'navigation', 'secondary') else 'plain',
                 'align': item.get('align') if item.get('align') in ('left', 'center', 'right') else 'left',
                 'width': item.get('width') if item.get('width') in ('normal', 'wide') else 'normal'}
        # Private editor-only label; never rendered by the public block template.
        editor_name = text(item.get('editor_name', ''), 100).strip()
        if editor_name:
            block['editor_name'] = editor_name
        if block['tone'] == 'custom':
            color = item.get('background', '#ffffff')
            if not isinstance(color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', color):
                raise ValueError('Invalid background color')
            block['background'] = color.lower()
        fg = item.get('foreground')
        if isinstance(fg, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', fg):
            block['foreground'] = fg.lower()
        if kind in APPEARANCE_FIELDS and 'appearance' in item:
            block['appearance'] = validate_appearance(item['appearance'], APPEARANCE_FIELDS[kind])
        if kind == 'divider':
            line_width = item.get('line_width', 2)
            line_style = item.get('line_style', 'single')
            line_color = item.get('line_color', '#a5b3be')
            if type(line_width) is not int or not 1 <= line_width <= 20:
                raise ValueError('Divider line width must be 1–20 px')
            if line_style not in ('single', 'double', 'dashed', 'dotted', 'fade', 'wave', 'wave-tight', 'zigzag', 'arc', 'swoosh'):
                raise ValueError('Invalid divider line style')
            if not isinstance(line_color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', line_color):
                raise ValueError('Invalid divider line color')
            block.update(line_width=line_width, line_style=line_style, line_color=line_color.lower())
            if line_style in ('wave', 'wave-tight', 'zigzag', 'arc', 'swoosh'):
                block['line_path'] = divider_wave_path(line_style)
        if kind == 'category':
            block['category'] = text(item.get('category', ''), 200)
            count = item.get('count', 4)
            if type(count) is not int or not 1 <= count <= 16:
                raise ValueError('Use between 1 and 16 items')
            block['count'] = count
        if kind in {'heading', 'button', 'icon_button'}:
            block['text'] = text(item.get('text', ''), 500)
        if kind == 'icon':
            name = item.get('icon_name', 'star')
            if name not in ICON_BUTTON_NAMES:
                raise ValueError('Invalid icon symbol')
            block['icon_name'] = name
            block['icon_label'] = text(item.get('icon_label', ''), 160)
        if kind == 'heading':
            block['level'] = item.get('level') if item.get('level') in ('h1', 'h2', 'h3') else 'h2'
            if 'accent' in item:
                block['accent'] = text(item['accent'], 160)
        elif kind == 'section':
            if depth >= 3:
                raise ValueError('Use at most three levels of sections')
            url = text(item.get('image', ''), 2048)
            block['image'] = safe_url(url, media=True)
            if url and not block['image']:
                raise ValueError('Invalid section image URL')
            svg_url = text(item.get('svg_url', ''), 100)
            if svg_url:
                if not re.fullmatch(r'/static/images/' + SECTION_SVG_FILENAME, svg_url):
                    raise ValueError('Invalid generated section SVG URL')
                block['svg_url'] = svg_url
            anchor = text(item.get('anchor', ''), 80)
            if anchor:
                if anchor in anchors or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]*', anchor):
                    raise ValueError('Invalid or duplicate section anchor')
                anchors.add(anchor)
            block['anchor'] = anchor
            block['children'] = _validate_blocks(item.get('children', []), depth + 1, remaining, anchors)
        elif kind == 'legacy_html':
            # Keep source verbatim; sanitize only when rendering. Original post fields also remain untouched.
            block['html'] = text(item.get('html', ''), MAX_DOCUMENT_BYTES)
        elif kind == 'text':
            block['html'] = clean_inline(text(item.get('html', '')))
        elif kind == 'quote':
            block['text'] = text(item.get('text', ''), 5000)
            block['attribution'] = text(item.get('attribution', ''), 500)
        elif kind == 'callout':
            block['title'] = text(item.get('title', ''), 500)
            block['text'] = text(item.get('text', ''), 5000)
            image_url = text(item.get('image_url', ''), 2048)
            block['image_url'] = safe_url(image_url, media=True)
            if image_url and not block['image_url']:
                raise ValueError('Invalid callout image URL')
            block['image_alt'] = text(item.get('image_alt', ''), 500)
            card_icon = item.get('card_icon', '')
            block['card_icon'] = card_icon if card_icon in ICON_BUTTON_NAMES else ''
            block['card_link_label'] = text(item.get('card_link_label', ''), 160)
            raw_link = text(item.get('card_link_url', ''), 2048).strip()
            block['card_link_url'] = safe_url(raw_link) if raw_link else ''
            if raw_link and not block['card_link_url']:
                raise ValueError('Invalid feature card link URL')
        elif kind in {'stats', 'team', 'faq'}:
            items = item.get('items', [])
            if not isinstance(items, list) or len(items) > (8 if kind in {'stats', 'team'} else 20):
                raise ValueError('Invalid block items')
            fields = ({'value': 100, 'label': 500, 'prefix': 30, 'suffix': 30} if kind == 'stats'
                      else {'name': 200, 'title': 300} if kind == 'team'
                      else {'question': 500, 'answer': 5000})
            block['items'] = []
            for entry in items:
                if not isinstance(entry, dict):
                    raise ValueError('Invalid block item')
                member = {key: text(entry.get(key, ''), limit) for key, limit in fields.items()}
                if kind == 'stats':
                    icon = entry.get('icon', '')
                    member['icon'] = icon if icon in ICON_BUTTON_NAMES else ''
                if kind == 'team':
                    raw_photo = text(entry.get('photo', ''), 2048)
                    member['photo'] = safe_url(raw_photo, media=True)
                    if raw_photo and not member['photo']:
                        raise ValueError('Invalid team member photo')
                    member['bio'] = text(entry.get('bio', ''), 1500)
                    # Optional public profile links; empty values are deliberately omitted.
                    for link_key in ('twitter', 'linkedin', 'website'):
                        raw_link = text(entry.get(link_key, ''), 2048).strip()
                        link = safe_url(raw_link) if raw_link else ''
                        if raw_link and (not link or not link.startswith(('http://', 'https://'))):
                            raise ValueError(f'Invalid team {link_key} URL')
                        if link and link_key in ('twitter', 'linkedin'):
                            hostname = (urlsplit(link).hostname or '').lower()
                            permitted = ({'twitter.com', 'www.twitter.com', 'x.com', 'www.x.com'}
                                         if link_key == 'twitter'
                                         else {'linkedin.com', 'www.linkedin.com', 'lnkd.in'})
                            if hostname not in permitted:
                                raise ValueError(f'Invalid team {link_key} URL')
                        member[link_key] = link
                    email_address = text(entry.get('email', ''), 254).strip()
                    if email_address and not re.fullmatch(r'[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+', email_address):
                        raise ValueError('Invalid team email address')
                    member['email'] = email_address
                    member['shape'] = entry.get('shape') if entry.get('shape') in ('circle', 'rectangle') else 'rectangle'
                    member['fit'] = entry.get('fit') if entry.get('fit') in ('cover', 'contain') else 'cover'
                    member['orientation'] = entry.get('orientation') if entry.get('orientation') in ('landscape', 'portrait') else 'landscape'
                    # Non-destructive crop: zoom and focal point survive editing and publication.
                    for key, default, minimum, maximum in (
                        ('zoom', 1.0, 1.0, 3.0),
                        ('focal_x', 50.0, 0.0, 100.0),
                        ('focal_y', 50.0, 0.0, 100.0),
                    ):
                        value = entry.get(key, default)
                        if isinstance(value, bool) or not isinstance(value, (int, float)) or not minimum <= value <= maximum:
                            raise ValueError('Invalid team photo crop')
                        member[key] = round(float(value), 2)
                block['items'].append(member)
        elif kind == 'list':
            items = item.get('items', [])
            if not isinstance(items, list) or len(items) > 100:
                raise ValueError('Invalid list')
            block.update(items=[text(entry, 2000) for entry in items], ordered=item.get('ordered') is True)
        elif kind == 'chart':
            chart_type = item.get('chart_type', 'column')
            if chart_type not in ('bar', 'column', 'pie'):
                raise ValueError('Invalid chart type')
            block['chart_type'] = chart_type
            for key in ('title', 'x_label', 'y_label'):
                block[key] = text(item.get(key, ''), 200)
            block['legend'] = item.get('legend', True) is True
            block['show_values'] = item.get('show_values', True) is True
            rows = item.get('chart_data', [])
            if not isinstance(rows, list) or not 1 <= len(rows) <= 30:
                raise ValueError('Use between 1 and 30 chart rows')
            block['chart_data'] = []
            for row in rows:
                if not isinstance(row, dict):
                    raise ValueError('Invalid chart row')
                value = row.get('value')
                if type(value) not in (int, float) or abs(value) > 1e12 or not math.isfinite(value):
                    raise ValueError('Invalid chart value')
                if chart_type == 'pie' and value < 0:
                    raise ValueError('Pie chart values must be non-negative')
                color = row.get('color', '#5144c7')
                if not isinstance(color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', color):
                    raise ValueError('Invalid chart color')
                block['chart_data'].append({'label': text(row.get('label', ''), 120), 'value': value, 'color': color})
        elif kind == 'table':
            rows = item.get('rows', [])
            if not isinstance(rows, list) or len(rows) > 30:
                raise ValueError('Use at most 30 rows')
            if any(not isinstance(row, list) or not 1 <= len(row) <= 8 for row in rows):
                raise ValueError('Use at most 8 columns')
            if rows and any(len(row) != len(rows[0]) for row in rows):
                raise ValueError('Table rows must have the same number of cells')
            block['rows'] = [[text(cell, 1000) for cell in row] for row in rows]
            block['caption'] = text(item.get('caption', ''), 500)
            if 'header' in item and not isinstance(item['header'], bool):
                raise ValueError('Invalid table header setting')
            block['header'] = item.get('header', True)
            if 'cell_styles' in item:
                styles = item['cell_styles']
                if not isinstance(styles, list) or len(styles) != len(rows):
                    raise ValueError('Invalid table cell styles')
                block['cell_styles'] = []
                for row, style_row in zip(rows, styles):
                    if not isinstance(style_row, list) or len(style_row) != len(row):
                        raise ValueError('Invalid table cell styles')
                    block['cell_styles'].append([
                        validate_appearance(style, {'background': 'color', 'color': 'color'}) for style in style_row
                    ])
        elif kind in {'image', 'video'}:
            url = text(item.get('url', ''), 2048)
            block['url'] = safe_url(url, media=True)
            if url and (not block['url'] or (kind == 'video' and not video_source(url))):
                raise ValueError('Invalid media URL')
            block['caption'] = text(item.get('caption', ''), 500)
            block['alt'] = text(item.get('alt', ''), 500)
            if kind == 'image':
                link_url = text(item.get('link_url', ''), 2048)
                block['link_url'] = (link_url if re.fullmatch(
                    r'#[A-Za-z][A-Za-z0-9_-]{0,79}', link_url
                ) else safe_url(link_url))
                if link_url and not block['link_url']:
                    raise ValueError('Invalid image link URL')
                block['link_target'] = ('new_tab' if item.get('link_target') == 'new_tab'
                                        else 'same_tab')
        elif kind in {'button', 'icon_button'}:
            if kind == 'icon_button':
                icon_name = item.get('icon_name', 'house')
                if icon_name not in ICON_BUTTON_NAMES:
                    raise ValueError('Invalid icon button symbol')
                block['icon_name'] = icon_name
                if not block['text'].strip():
                    raise ValueError('Icon button requires an accessible label')
            url = text(item.get('url', ''), 2048).strip() or '#'
            block['url'] = url if url == '#' or re.fullmatch(r'#[A-Za-z][A-Za-z0-9_-]{0,79}', url) else safe_url(url)
            if url and not block['url']:
                raise ValueError('Invalid link URL')
        result.append(block)
    return result


def read_document(raw):
    try:
        return validate_document(raw)
    except ValueError:
        return []


def render_blocks(blocks):
    """Prepare display values for blocks and their nested content."""
    return [dict(block, video=video_source(block['url'])) if block['type'] == 'video'
            else dict(block, children=render_blocks(block['children'])) if block['type'] == 'section'
            else dict(block, html=clean_html(block['html'])) if block['type'] == 'legacy_html'
            else block for block in blocks]


def clean_html(value: str) -> str:
    allowed_tags = {
        "p", "br", "strong", "b", "em", "i", "u", "h1", "h2", "h3", "h4",
        "blockquote", "ul", "ol", "li", "pre", "code", "a", "table", "thead",
        "tbody", "tr", "th", "td",
    }
    value = re.sub(r"<\s*script.*?>.*?<\s*/\s*script\s*>", "", value, flags=re.I | re.S)
    value = re.sub(r"\son\w+\s*=\s*(['\"]).*?\1", "", value, flags=re.I | re.S)

    def replace_tag(match: re.Match[str]) -> str:
        raw = match.group(0)
        tag_match = re.match(r"</?\s*([a-z0-9]+)", raw, flags=re.I)
        if not tag_match:
            return ""
        tag = tag_match.group(1).lower()
        if tag not in allowed_tags:
            return ""
        if raw.startswith("</"):
            return f"</{tag}>"
        attrs = ""
        if tag == "a":
            href_match = re.search(r'href\s*=\s*["\']([^"\']+)["\']', raw, flags=re.I)
            if href_match and href_match.group(1).startswith(("http://", "https://", "mailto:")):
                attrs = f' href="{html.escape(href_match.group(1), quote=True)}" target="_blank" rel="noopener"'
        return f"<{tag}{attrs}>"

    cleaned = re.sub(r"<[^>]+>", replace_tag, value)
    return cleaned.strip() or "<p></p>"
