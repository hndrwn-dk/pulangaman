# Google Play assets

Everything for the PulangAman store listing, in Indonesian (`id`) and English (`en`). All screens come from the real app with a sample family (Ibu Sari, Andi, Pak Budi) and public places in Menteng, Jakarta. The labels of two other places were masked on the map.

## What goes where

| Play Console field | Upload | Format |
| --- | --- | --- |
| App icon | `icon/app_icon_512.png` | 512 x 512, 32-bit PNG |
| Feature graphic | `feature_graphic/feature_graphic_1024x500_<lang>.png` | 1024 x 500, no transparency |
| Phone screenshots | all 8 files in `phone_screenshots/<lang>/`, in number order | 1080 x 1920 JPEG |
| 7-inch tablet screenshots | all 4 files in `tablet_7_inch/<lang>/` | 1080 x 1920 JPEG |
| 10-inch tablet screenshots | all 4 files in `tablet_10_inch/<lang>/` | 2560 x 1440 JPEG |
| Preview video | YouTube link | The MP4 files are not in git because of their size |
| Name and descriptions | `listing/listing_<lang>.md` | |
| Alt text | `listing/alt_text.md` | |
| Everything else in Play Console | `listing/play_console_checklist.md` | |

Keep the screenshots in order. The road and the 3D objects continue from one image to the next.

## Not for upload to Google Play

- `extra_screenshots/`: four more per language for the website or README. Google Play takes at most 8 phone screenshots.
- `icon/app_icon_1024.png`: large master for other uses. Google Play wants the 512 version.
- `video/`: thumbnails to set on YouTube.

Do not round the icon's corners. Google Play does that.
