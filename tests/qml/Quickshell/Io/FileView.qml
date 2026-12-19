import QtQml

QtObject {
  property string path
  property bool printErrors
  property bool blockAllReads
  property string contents: ""
  property string current: ""
  function reload() { current = contents }
  function text() { return current }
}
