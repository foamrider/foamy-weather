import QtQuick
import Quickshell.Io
import "kit/FoamyNative.js" as FoamyNative
import "Model.js" as Model

QtObject {
  id: root
  required property string path
  required property bool watchChanges
  onWatchChangesChanged: if (!watchChanges && watcher)
    watcher.path = ""

  property FileView watcher: FileView {
    preload: false
    watchChanges: true
    printErrors: false
    onFileChanged: root.readFile()
  }

  signal readFinished(int exitCode, string contents)
  readonly property bool reading: reader.inFlight || readQueued
  property bool readQueued: false

  function readFile() {
    if (!watchChanges) {
      readQueued = false
      return
    }
    if (reader.inFlight)
      readQueued = true
    else {
      readQueued = false
      // A migration may have created the directory since the last watch.
      watcher.path = ""
      watcher.path = path
      reader.inFlight = true
      reader.running = true
    }
  }

  // FileView only watches. The helper limits bytes before they enter stdout
  // and checks the open file type. Coalesce changes during a read and discard
  // its outdated snapshot.
  property Process readerProcess: Process {
    id: reader
    property bool inFlight: false
    command: ["timeout", "--kill-after=1s", "3s"].concat(FoamyNative.command(FoamyNative.localPath(Qt.resolvedUrl(".")), Model.HELPER, ["read-settings", root.path]))
    stdout: StdioCollector {
      id: output
      waitForEnd: true
    }
    onExited: exitCode => finish(exitCode)
    onRunningChanged: if (!running)
      finish(-1)
    function finish(exitCode) {
      if (!inFlight)
        return
      inFlight = false
      if (root.readQueued)
        Qt.callLater(root.readFile)
      else if (root.watchChanges)
        root.readFinished(exitCode, exitCode === 0 ? output.text : "")
    }
  }
}
