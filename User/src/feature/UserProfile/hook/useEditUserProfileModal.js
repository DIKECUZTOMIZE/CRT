import { useEffect, useRef, useState } from "react";

import { uploadUserAvatar } from "../api/userProfile.api.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const useEditUserProfileModal = ({ isOpen, profile, onSave, onClose }) => {
  const [formData, setFormData] = useState(profile || { personal: {} });
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const fileInputRef = useRef(null);
  const dirtyFieldsRef = useRef(new Set());
  const wasOpenRef = useRef(false);
  const uploadSessionRef = useRef(0);

  useEffect(() => {
    if (isOpen !== wasOpenRef.current) {
      wasOpenRef.current = isOpen;
      uploadSessionRef.current += 1;
      dirtyFieldsRef.current.clear();
      setFormData(profile || { personal: {} });
      setUploadError("");
      setIsUploading(false);
    } else if (isOpen) {
      const dirtyFields = new Set(dirtyFieldsRef.current);
      setFormData((previous) => ({
        ...profile,
        personal: {
          ...profile?.personal,
          ...Object.fromEntries(
            [...dirtyFields].map((field) => [field, previous?.personal?.[field]])
          ),
        },
      }));
    }
  }, [profile, isOpen]);

  const handleClose = () => {
    uploadSessionRef.current += 1;
    onClose();
  };

  const handleChange = (field, value) => {
    dirtyFieldsRef.current.add(field);
    setFormData((prev) => ({
      ...prev,
      personal: {
        ...(prev?.personal || {}),
        [field]: value,
      },
    }));
  };

  const handleImageUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setUploadError("Please select a valid image file.");
      event.target.value = "";
      return;
    }

    setIsUploading(true);
    setUploadError("");
    const uploadSession = uploadSessionRef.current;

    try {
      const imageUrl = await uploadUserAvatar(file);
      if (uploadSession !== uploadSessionRef.current) return;
      if (!imageUrl) {
        throw new Error("Image upload failed.");
      }

      dirtyFieldsRef.current.add("avatar");
      setFormData((prev) => ({
        ...prev,
        personal: {
          ...(prev?.personal || {}),
          avatar: imageUrl,
        },
      }));
    } catch (error) {
      if (uploadSession === uploadSessionRef.current) {
        setUploadError(error?.message || "Image upload failed");
      }
    } finally {
      if (uploadSession === uploadSessionRef.current) {
        setIsUploading(false);
        event.target.value = "";
      }
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setUploadError("");

    const fullName = String(formData?.personal?.fullName || "").trim();
    const email = String(formData?.personal?.email || "").trim();

    if (!fullName) {
      setUploadError("Full name is required.");
      return;
    }

    if (!EMAIL_REGEX.test(email)) {
      setUploadError("Enter a valid email address.");
      return;
    }

    const saveSession = uploadSessionRef.current;
    const isCurrent = () => saveSession === uploadSessionRef.current;
    try {
      await onSave(formData, { isCurrent });
      if (saveSession === uploadSessionRef.current) {
        handleClose();
      }
    } catch (error) {
      if (saveSession === uploadSessionRef.current) {
        setUploadError(error?.message || "Profile update failed. Please try again.");
      }
    }
  };

  return {
    formData,
    isUploading,
    uploadError,
    fileInputRef,
    setUploadError,
    handleChange,
    handleImageUpload,
    handleSubmit,
    handleClose,
  };
};

export default useEditUserProfileModal;
