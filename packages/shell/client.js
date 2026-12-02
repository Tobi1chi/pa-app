window.__ModuleLoader__.load({
  id: '@pa-app/shell',
  factory: require => {
    const { createElement: h } = require('react')
    const { attentionRowsSlot, installOwnerSections, modelRowsSlot, ModelRow, ownerRows, SettingRow, useOwnerForm } = require('@pa-ui/dsh')
    const id = 'pa-shell'
    const inject = ['slots', 'configForms', 'remote', 'remote.session']

    function apply(ctx) {
      const form = ctx.configForms.get(id)
      function Dream({ groups, loading }) {
        const { value, disabled, error, write } = useOwnerForm(form)
        return h('div', null, h(ModelRow, {
          title: '夜间整理', value: value?.dreamModel, fallback: '未配置', groups,
          disabled: disabled || loading, onChange: model => write(['dreamModel'], model),
        }), error && h('p', { className: 'pa-error', role: 'alert' }, error))
      }
      function Digest() {
        const { value, disabled, error, write } = useOwnerForm(form)
        const enabled = value?.digestEnabled !== false
        return h('div', null, h(SettingRow, { title: '晨报' },
          h('input', { type: 'time', className: 'pa-field', 'aria-label': '晨报时间', value: value?.digestAt || '08:00',
            disabled, onChange: event => { if (event.target.value) void write(['digestAt'], event.target.value) } }),
          h('label', null, h('input', { type: 'checkbox', role: 'switch', checked: enabled, disabled,
            onChange: event => write(['digestEnabled'], event.target.checked) }), enabled ? '已开启' : '已关闭'),
        ), error && h('p', { className: 'pa-error', role: 'alert' }, error))
      }
      ctx.effect(() => installOwnerSections(ctx, id, '/pa-shell/providers'))
      ctx.effect(() => ownerRows(ctx, id, modelRowsSlot, Dream, 30))
      ctx.effect(() => ownerRows(ctx, id, attentionRowsSlot, Digest, 0))
    }
    return { apply, inject }
  },
})
