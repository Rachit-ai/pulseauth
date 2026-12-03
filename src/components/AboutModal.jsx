import Modal from './Modal.jsx';
import AboutContent from './AboutContent.jsx';

/**
 * "About PulseAuth" dialog (CONTRACT §7). Opened from the "100% Local • Zero-Knowledge Vault" badge
 * and the app menu; AboutContent puts the Security Model first, right under the version line.
 *
 * Uses no AppContext, so it also works on the screens shown before unlock (welcome, locked).
 *
 * @param {{ onClose: () => void }} props
 */
export default function AboutModal({ onClose }) {
  return (
    <Modal
      title="About PulseAuth"
      size="lg"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <AboutContent headingLevel={3} />
    </Modal>
  );
}
