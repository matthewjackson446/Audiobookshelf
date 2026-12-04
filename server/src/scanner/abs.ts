import { createRequire } from 'node:module'

/**
 * The official server's scanner helpers, copied unchanged into vendor/abs/scan (file objects, ffprobe parsing,
 * folder grouping, OPF/NFO/EPUB/metadata.json parsing, track ordering and chapters), so scanned JSON matches it.
 * Typed loosely: their objects go straight into the database and the API's JSON.
 */
const require = createRequire(import.meta.url)
const load = (name: string) => require(`../vendor/abs/scan/${name}.cjs`)

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface FileMetadataJSON {
  filename: string
  ext: string
  path: string
  relPath: string
  size: number
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
}
export interface LibraryFileJSON {
  ino: string
  metadata: FileMetadataJSON
  isSupplementary: boolean | null
  addedAt: number
  updatedAt: number
  fileType: string
}
/** A LibraryFile instance (vendor/abs/scan/LibraryFile.cjs). */
export interface LibraryFileObj {
  ino: string
  metadata: FileMetadataJSON & { format: string; clone(): any }
  isSupplementary: boolean | null
  addedAt: number
  updatedAt: number
  readonly fileType: string
  readonly isEBookFile: boolean
  toJSON(): LibraryFileJSON
  setDataFromPath(path: string, relPath: string): Promise<void>
}
/** An AudioFile instance (vendor/abs/scan/AudioFile.cjs). */
export interface AudioFileObj {
  index: number | null
  ino: string
  metadata: FileMetadataJSON & { filenameNoExt: string }
  duration: number
  chapters: any[]
  embeddedCoverArt: string | null
  metaTags: Record<string, any> & { toJSON(): Record<string, string> }
  toJSON(): Record<string, any>
  updateFromScan(scanned: AudioFileObj): boolean
  [k: string]: any
}
export interface FilePathItem {
  name: string
  path: string
  reldirpath: string
  fullpath: string
  extension: string
  deep: number
}
export interface FilenameMetadata {
  title: string
  subtitle?: string | null
  asin?: string | null
  authors?: string[]
  narrators?: string[]
  seriesName?: string | null
  seriesSequence?: string | null
  publishedYear?: string | null
}
export interface EbookScanData {
  path: string
  ebookFormat: string
  ebookCoverPath?: string
  metadata?: Record<string, any>
}
export interface ScanLog {
  addLog(level: number, ...args: unknown[]): void
}

export const runtime = load('runtime') as { metadataPath: string | null; scannerParseSubtitle: boolean; ffprobePath: string }
export const absLogger = load('logger') as { sink: null | ((level: 'debug' | 'info' | 'warn' | 'error', args: unknown[]) => void) }
export const globals = load('globals') as {
  SupportedImageTypes: string[]
  SupportedAudioTypes: string[]
  SupportedEbookTypes: string[]
  TextFileTypes: string[]
  MetadataFileTypes: string[]
}
export const { ScanResult, LogLevel } = load('constants') as {
  ScanResult: { NOTHING: 0; ADDED: 1; UPDATED: 2; REMOVED: 3; UPTODATE: 4 }
  LogLevel: { TRACE: 0; DEBUG: 1; INFO: 2; WARN: 3; ERROR: 4; FATAL: 5; NOTE: 6 }
}
export const LibraryFile = load('LibraryFile') as new (file?: LibraryFileJSON) => LibraryFileObj
export const AudioFile = load('AudioFile') as new (data?: Record<string, any>) => AudioFileObj
export const EBookFile = load('EBookFile') as new (file?: Record<string, any>) => { ebookFormat: string; metadata: FileMetadataJSON; toJSON(): Record<string, any> }

export const fileUtils = load('fileUtils') as {
  filePathToPOSIX(p: string): string
  isSameOrSubPath(parent: string, child: string): boolean
  getFileTimestampsWithIno(p: string): Promise<{ size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number; ino: string } | false>
  getFileMTimeMs(p: string): Promise<number>
  getIno(p: string): Promise<string | null>
  readTextFile(p: string): Promise<string>
  shouldIgnoreFile(p: string): string | null
  recurseFiles(p: string, relPathToReplace?: string | null): Promise<FilePathItem[]>
  getFilePathItemFromFileUpdate(u: { path: string; relPath: string }): FilePathItem
}
export const scandir = load('scandir') as {
  checkFilepathIsAudioFile(p: string): boolean
  groupFileItemsIntoLibraryItemDirs(mediaType: string, items: FilePathItem[], audiobooksOnly: boolean, includeNonMediaFiles?: boolean): Record<string, string[] | string>
  buildLibraryFile(itemPath: string, files: string[]): Promise<LibraryFileObj[]>
  getDataFromMediaDir(mediaType: string, folderPath: string, relPath: string): { mediaMetadata: FilenameMetadata; relPath: string; path: string }
}
export const audioFileScanner = load('AudioFileScanner') as {
  runSmartTrackOrder<T>(relPath: string, audioFiles: T[]): T[]
  executeMediaFileScans(mediaType: string, scanData: { mediaMetadata: FilenameMetadata | null }, files: (LibraryFileObj | LibraryFileJSON)[]): Promise<AudioFileObj[]>
  probeAudioFile(p: string): Promise<Record<string, any>>
  setBookMetadataFromAudioMetaTags(title: string, audioFiles: any[], bookMetadata: Record<string, any>, log: ScanLog): void
  setPodcastMetadataFromAudioMetaTags(audioFile: any, podcastMetadata: Record<string, any>, log: ScanLog): void
  setPodcastEpisodeMetadataFromAudioMetaTags(episode: Record<string, any>, log: ScanLog): void
}
export const parseEbookMetadata = load('parseEbookMetadata') as {
  parse(ebookFile: Record<string, any> | null): Promise<EbookScanData | null>
  extractCoverImage(data: EbookScanData, outputCoverPath: string): Promise<boolean>
}
export const parseOpfMetadata = load('parseOpfMetadata') as { parseOpfMetadataXML(xml: string): Promise<Record<string, any> | null> }
export const parseNfoMetadata = load('parseNfoMetadata') as { parseNfoMetadata(text: string): Record<string, any> | null }
export const abmetadataGenerator = load('abmetadataGenerator') as { parseJson(text: string, mediaType: string): Record<string, any> | null }
export const areEquivalent = load('areEquivalent') as (a: unknown, b: unknown) => boolean
