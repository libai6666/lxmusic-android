import { LIST_IDS } from '@/config/constant'
import { setTempList } from '@/core/list'
import { playList, playNext } from '@/core/player/player'
import { addTempPlayList } from '@/core/player/tempPlayList'
import settingState from '@/store/setting/state'
import { confirmDialog, openUrl, shareMusic, toast } from '@/utils/tools'
import { addDislikeInfo, hasDislike } from '@/core/dislikeList'
import playerState from '@/store/player/state'
import musicSdk from '@/utils/musicSdk'
import { toOldMusicInfo } from '@/utils'
import { addToDownloadQueue } from '@/core/download'

export const handlePlay = async(list: LX.Music.MusicInfoOnline[], index: number) => {
  if (!list.length) return
  const listId = `online_list_${Date.now()}`
  await setTempList(listId, [...list])
  void playList(LIST_IDS.TEMP, index)
}
export const handlePlayLater = (musicInfo: LX.Music.MusicInfoOnline, selectedList: LX.Music.MusicInfoOnline[], onCancelSelect: () => void) => {
  if (selectedList.length) {
    addTempPlayList(selectedList.map(s => ({ listId: '', musicInfo: s })))
    onCancelSelect()
  } else {
    addTempPlayList([{ listId: '', musicInfo }])
  }
}


export const handleShare = (musicInfo: LX.Music.MusicInfoOnline) => {
  shareMusic(settingState.setting['common.shareType'], settingState.setting['download.fileName'], musicInfo)
}

export const handleShowMusicSourceDetail = async(minfo: LX.Music.MusicInfoOnline) => {
  const url = musicSdk[minfo.source as LX.OnlineSource]?.getMusicDetailPageUrl(toOldMusicInfo(minfo))
  if (!url) return
  void openUrl(url)
}


export const handleDislikeMusic = async(musicInfo: LX.Music.MusicInfoOnline) => {
  const confirm = await confirmDialog({
    message: musicInfo.singer ? global.i18n.t('lists_dislike_music_singer_tip', { name: musicInfo.name, singer: musicInfo.singer }) : global.i18n.t('lists_dislike_music_tip', { name: musicInfo.name }),
    cancelButtonText: global.i18n.t('cancel_button_text_2'),
    confirmButtonText: global.i18n.t('confirm_button_text'),
    bgClose: false,
  })
  if (!confirm) return
  await addDislikeInfo([{ name: musicInfo.name, singer: musicInfo.singer }])
  toast(global.i18n.t('lists_dislike_music_add_tip'))
  if (hasDislike(playerState.playMusicInfo.musicInfo)) {
    void playNext(true)
  }
}

// 权限检查状态缓存
let hasStoragePermissionCache: boolean | null = null

export const handleDownload = async(musicInfo: LX.Music.MusicInfoOnline, selectedList?: LX.Music.MusicInfoOnline[]) => {
  // 先检查存储权限再入队，避免无权限时任务立即失败
  if (hasStoragePermissionCache == null) {
    let granted: boolean | null = true
    try {
      const { requestStoragePermission } = await import('@/utils/tools')
      granted = await requestStoragePermission()
    } catch {
      // 权限检查异常时继续执行，可能是设备不需要权限
      granted = true
    }
    hasStoragePermissionCache = granted
  }

  if (!hasStoragePermissionCache) {
    toast(global.i18n.t('storage_permission_tip_request'))
    return
  }

  if (selectedList && selectedList.length > 0) {
    let addedCount = 0
    for (const music of selectedList) {
      if (addToDownloadQueue(music)) addedCount++
    }
    toast(addedCount > 0 ? global.i18n.t('download_add_success') : global.i18n.t('download_add_duplicate'))
  } else {
    const added = addToDownloadQueue(musicInfo)
    toast(added ? global.i18n.t('download_add_success') : global.i18n.t('download_add_duplicate'))
  }
}

