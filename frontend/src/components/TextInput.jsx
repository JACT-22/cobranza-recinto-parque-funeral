import React from "react";

/**
 * TextInput
 * - Propaga todas las props extra al <input> (...props)
 * - onChange sigue entregando el evento (compatibilidad con tu uso actual)
 */
export default function TextInput({
  type = "text",
  placeholder = "",
  value,
  onChange,
  className = "",
  ...props
}) {
  return (
    <input
      type={type}
      placeholder={placeholder}
      value={value}
      onChange={onChange}
      className={
        "w-full p-2 rounded-md border border-gray-300 " +
        "focus:outline-none focus:ring-2 focus:ring-blue-500 " +
        "focus:border-blue-500 bg-gray-50 " +
        className
      }
      {...props}
    />
  );
}
