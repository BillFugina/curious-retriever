import { useId, type ComponentProps } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

/** Said under each detail that goes into the invitation. */
export const SHOWN_TO_CLIENT = 'Your client sees this in the invitation.'

/** The parts of a TanStack Form field these controls use. */
interface TextFieldApi {
  name: string
  state: { value: string; meta: { errors: unknown[] } }
  handleChange: (value: string) => void
  handleBlur: () => void
}

type Shared = { field: TextFieldApi; label: string; help?: string }

/** A visible label, the control, then what's wrong with it in words. */
function useField({ field, help }: Shared) {
  const id = useId()
  const first = field.state.meta.errors[0] as { message?: string } | string | undefined
  const problem = typeof first === 'string' ? first : first?.message
  const describedBy = [help && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(' ') || undefined
  return {
    id,
    problem,
    control: {
      id,
      name: field.name,
      value: field.state.value,
      onBlur: field.handleBlur,
      onChange: (event: { target: { value: string } }) => field.handleChange(event.target.value),
      'aria-invalid': problem ? true : undefined,
      'aria-describedby': describedBy,
    },
  }
}

function Wrap({ id, label, help, problem, children }: Omit<Shared, 'field'> & WrapProps) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-base font-bold">
        {label}
      </label>
      {help && (
        <p id={`${id}-help`} className="text-sm leading-5 text-muted-foreground">
          {help}
        </p>
      )}
      {children}
      {problem && (
        <p id={`${id}-problem`} role="alert" className="text-sm leading-5 text-destructive">
          {problem}
        </p>
      )}
    </div>
  )
}

type WrapProps = { id: string; problem: string | undefined; children: React.ReactNode }

export function TextField({ field, label, help, ...props }: Shared & ComponentProps<'input'>) {
  const { id, problem, control } = useField({ field, label, help })
  return (
    <Wrap id={id} label={label} help={help} problem={problem}>
      <Input {...props} {...control} />
    </Wrap>
  )
}

export function TextAreaField({ field, label, help, ...props }: Shared & ComponentProps<'textarea'>) {
  const { id, problem, control } = useField({ field, label, help })
  return (
    <Wrap id={id} label={label} help={help} problem={problem}>
      <Textarea {...props} {...control} />
    </Wrap>
  )
}
