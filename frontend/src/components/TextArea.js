import React from "react";

export default function TextArea({ placeholder = "", value, onChange, rows = 3 }) {
  return (
    <textarea
      placeholder={placeholder}
      value={value}
      onChange={onChange}
      rows={rows}
      className="w-full p-2 rounded-md border border-gray-300 
                 focus:outline-none focus:ring-2 focus:ring-blue-500 
                 focus:border-blue-500 bg-gray-50"
    />
  );
}
