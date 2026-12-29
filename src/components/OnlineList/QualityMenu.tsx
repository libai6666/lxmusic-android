import { useMemo, useRef, useImperativeHandle, forwardRef, useState } from 'react'
import { useI18n } from '@/lang'
import Menu, { type MenuType, type Position } from '@/components/common/Menu'
import { useSettingValue } from '@/store/setting/hook'
import { scaleSizeW } from '@/utils/pixelRatio'
import type { SelectInfo } from './ListMenu'

export type {
  Position,
}

export interface QualityMenuProps {
  onSelect: (selectInfo: SelectInfo, quality: LX.Quality | null) => void
}
export interface QualityMenuType {
  show: (selectInfo: SelectInfo, position: Position) => void
}

// 按音质从高到低排序展示
const QUALITY_PRIORITY: LX.Quality[] = ['wav', 'flac24bit', 'flac', 'ape', '320k', '192k', '128k']

export default forwardRef<QualityMenuType, QualityMenuProps>((props: QualityMenuProps, ref) => {
  const t = useI18n()
  const [visible, setVisible] = useState(false)
  const [selectInfo, setSelectInfo] = useState<SelectInfo | null>(null)
  const menuRef = useRef<MenuType>(null)
  const defaultQuality = useSettingValue('download.downloadQuality')

  useImperativeHandle(ref, () => ({
    show(info, position) {
      setSelectInfo(info)
      if (visible) menuRef.current?.show(position)
      else {
        setVisible(true)
        requestAnimationFrame(() => {
          menuRef.current?.show(position)
        })
      }
    },
  }))

  const menus = useMemo(() => {
    const qualitys = selectInfo?.musicInfo?.meta?.qualitys ?? []
    const items: Array<{ action: string, label: string }> = [
      { action: 'default', label: `${t('download_quality_default')} (${defaultQuality})` },
    ]
    for (const q of QUALITY_PRIORITY) {
      const info = qualitys.find(sq => sq.type == q)
      if (!info) continue
      items.push({ action: q, label: info.size ? `${q} (${info.size})` : q })
    }
    return items
  }, [t, defaultQuality, selectInfo])

  const handleMenuPress = ({ action }: typeof menus[number]) => {
    if (!selectInfo) return
    props.onSelect(selectInfo, action == 'default' ? null : action as LX.Quality)
  }

  return (
    visible
      ? <Menu ref={menuRef} menus={menus} onPress={handleMenuPress} width={scaleSizeW(180)} />
      : null
  )
})
