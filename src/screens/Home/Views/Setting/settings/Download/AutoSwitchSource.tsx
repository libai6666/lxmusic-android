import { memo } from 'react'

import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import CheckBoxItem from '../../components/CheckBoxItem'

export default memo(() => {
  const t = useI18n()
  const autoSwitchSource = useSettingValue('download.autoSwitchSource')

  const handleChange = (value: boolean) => {
    updateSetting({ 'download.autoSwitchSource': value })
  }

  return (
    <CheckBoxItem
      check={autoSwitchSource}
      onChange={handleChange}
      label={t('download_config_auto_switch_source')}
      helpDesc={t('download_config_auto_switch_source_tip')}
    />
  )
})
