import { CircleHelp } from 'lucide-react';

export default function HelpButton({ onClick, label = '查看帮助' }: {
    onClick: () => void;
    label?: string;
}) {
    return <button className="button" aria-label={label} title={label} onClick={onClick}><CircleHelp size={15}/>{label}</button>;
}
