export function useFeedbackPanel() {
  const isOpen = useState('feedback-panel-open', () => false)
  function open() {
    isOpen.value = true
  }
  function close() {
    isOpen.value = false
  }
  return { isOpen, open, close }
}
