// Talevault Server: an Audiobookshelf-compatible server.
// Ported from Audiobookshelf's objects/Task.js and managers/TaskManager.js (https://github.com/advplyr/audiobookshelf,
// v2.38.0), GPL-3.0. Changes: TypeScript; the socket hub is passed in.
import { randomUUID } from 'node:crypto'
import type { SocketHub } from '../socket.js'

export interface TaskString {
  text: string
  key?: string
  subs?: (string | number)[]
}

/** A background job the clients show in their task list: library scans, watcher scans, and later downloads. */
export class Task {
  id = ''
  action = ''
  data: Record<string, unknown> = {}
  title: string | null = null
  titleKey: string | null = null
  titleSubs: (string | number)[] | null = null
  description: string | null = null
  descriptionKey: string | null = null
  descriptionSubs: (string | number)[] | null = null
  error: string | null = null
  errorKey: string | null = null
  errorSubs: (string | number)[] | null = null
  showSuccess = false
  isFailed = false
  isFinished = false
  startedAt: number | null = null
  finishedAt: number | null = null
  failedAt: number | null = null

  toJSON() {
    return {
      id: this.id,
      action: this.action,
      data: this.data ? { ...this.data } : {},
      title: this.title,
      titleKey: this.titleKey,
      titleSubs: this.titleSubs,
      description: this.description,
      descriptionKey: this.descriptionKey,
      descriptionSubs: this.descriptionSubs,
      error: this.error,
      errorKey: this.errorKey,
      errorSubs: this.errorSubs,
      showSuccess: this.showSuccess,
      isFailed: this.isFailed,
      isFinished: this.isFinished,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt
    }
  }

  setData(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data: Record<string, unknown> = {}) {
    this.id = randomUUID()
    this.action = action
    this.data = { ...data }
    this.title = title.text
    this.titleKey = title.key || null
    this.titleSubs = title.subs || null
    this.description = description?.text || null
    this.descriptionKey = description?.key || null
    this.descriptionSubs = description?.subs || null
    this.showSuccess = showSuccess
    this.startedAt = Date.now()
  }

  setFailed(message: TaskString) {
    this.error = message.text
    this.errorKey = message.key || null
    this.errorSubs = message.subs || null
    this.isFailed = true
    this.failedAt = Date.now()
    this.setFinished()
  }

  setFinished(newDescription: TaskString | null = null, clearDescription = false) {
    if (newDescription) {
      this.description = newDescription.text
      this.descriptionKey = newDescription.key || null
      this.descriptionSubs = newDescription.subs || null
    } else if (clearDescription) {
      this.description = null
      this.descriptionKey = null
      this.descriptionSubs = null
    }
    this.isFinished = true
    this.finishedAt = Date.now()
  }
}

export class TaskManager {
  tasks: Task[] = []

  constructor(private readonly sockets: SocketHub) {}

  addTask(task: Task) {
    this.tasks.push(task)
    this.sockets.emitter('task_started', task.toJSON())
  }

  taskFinished(task: Task) {
    if (!this.tasks.some((t) => t.id === task.id)) return
    this.tasks = this.tasks.filter((t) => t.id !== task.id)
    this.sockets.emitter('task_finished', task.toJSON())
  }

  createAndAddTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data: Record<string, unknown> = {}) {
    const task = new Task()
    task.setData(action, title, description, showSuccess, data)
    this.addTask(task)
    return task
  }

  /** A task that failed before it started: shown to clients, never listed. */
  createAndEmitFailedTask(action: string, title: TaskString, description: TaskString | null, error: TaskString) {
    const task = new Task()
    task.setData(action, title, description, false)
    task.setFailed(error)
    this.sockets.emitter('task_started', task.toJSON())
    return task
  }
}
