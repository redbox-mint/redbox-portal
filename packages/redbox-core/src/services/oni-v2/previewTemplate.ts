// Owned by Oni. ro-crate-html-lite supplies the entity graph and autoescaped
// Nunjucks environment. All metadata stays in escaped text or quoted attributes.
export const ONI_PREVIEW_TEMPLATE = `
{% macro link(value) %}
  {% if value is string and (value.startsWith('https://') or value.startsWith('http://')) %}
    <a href="{{ value }}">{{ value }}</a>
  {% else %}
    {{ value }}
  {% endif %}
{% endmacro %}
{% macro label(item) -%}
  {{ item.props.name.fwd[0].value or item.props["http://schema.org/name"].fwd[0].value or item.id }}
{%- endmacro %}
{% macro entity(item) %}
  <section id="{{ item.id }}">
    <h2>{{ label(item) }}</h2>
    <p>{{ item.type | join(", ") }} · {{ item.id }}</p>
    {% if item.type.includes("File") %}
      {% if item.id.startsWith("https://") or item.id.startsWith("http://") %}
        {{ link(item.id) }}
      {% elif not item.id.startsWith("/") and not item.id.includes(":") and not item.id.split("/").includes("..") %}
        <a href="{% for segment in item.id.split('/') %}{{ '/' if not loop.first }}{{ segment | urlencode }}{% endfor %}">Open file location</a>
      {% endif %}
    {% endif %}
    <dl>
      {% for uri, prop in item.props %}
        {% for values in [prop.fwd, prop.rev] %}
          {% if values.length %}
            <dt>{{ prop.label }}{% if loop.last %} (reverse){% endif %}</dt>
            {% for val in values %}
              <dd>
                {% if val.target_id %}
                  <a href="#{{ val.target_id | urlencode }}">{{ val.target_name }}</a>
                {% elif val.url %}
                  {{ link(val.url) }}
                {% elif prop.label == 'url' %}
                  {{ link(val.value) }}
                {% else %}
                  {{ val.value }}
                {% endif %}
              </dd>
            {% endfor %}
          {% endif %}
        {% endfor %}
      {% endfor %}
    </dl>
  </section>
{% endmacro %}
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>{{ label(data.ids[data.entryPoint]) }}</title>
  <style>
    body { max-width: 62rem; margin: auto; padding: 1rem; font: 1rem/1.5 system-ui; overflow-wrap: anywhere }
    a { color: #07569b } dt { font-weight: bold } dd { margin: 0 0 .5rem 1rem; white-space: pre-line }
    section { border-top: 1px solid #ccc; margin-top: 2rem } :target { background: #f1f7fc }
  </style>
</head>
<body>
  <h1>{{ label(data.ids[data.entryPoint]) }}</h1>
  <nav aria-label="Browse by type of entity">
    {% for type, ids in data.types %}
      <a href="#types_{{ type | urlencode }}">{{ type }} ({{ ids.length }})</a>
    {% endfor %}
  </nav>
  <main>
    {{ entity(data.ids[data.entryPoint]) }}
    {% for type, ids in data.types %}
      <h2 id="types_{{ type }}">{{ type }}</h2>
      <ul>{% for id in ids %}<li><a href="#{{ id | urlencode }}">{{ label(data.ids[id]) }}</a></li>{% endfor %}</ul>
    {% endfor %}
    {% for id, item in data.ids %}
      {% if id != data.entryPoint %}{{ entity(item) }}{% endif %}
    {% endfor %}
  </main>
</body>
</html>`;
